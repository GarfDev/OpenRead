import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { catalog, session, volunteer } from './mirror.mjs'

const hash = (b) => createHash('sha256').update(b).digest('hex')
const bytes = Buffer.from('Orchard volunteers.\n'.repeat(200))
const id = hash(bytes)
const row = (p, key) => p.locator('tr[data-id="' + key + '"]')
async function settings(p, ...roles) {
  await p.click('#manageHosts')
  if (!(await p.isVisible('#indexPublish'))) await p.click('#indexSettings summary')
  for (const k of ['Publish', 'Cache', 'Serve']) assert(!(await p.isChecked('#index' + k)))
  for (const role of roles) await p.check('#index' + role)
  await p.click('#saveHosts')
  await p.waitForSelector('#hosts', { state: 'hidden' })
}
async function publish(p, name, buffer) {
  await p.click('#add')
  await p.setInputFiles('#file', { name, mimeType: 'text/plain', buffer })
  assert(!(await p.isChecked('#rights')))
  await p.check('#rights')
  await p.click('#publish')
  await row(p, hash(buffer)).waitFor()
}

export async function handoff(open, url) {
  const origin = await open('/publisher')
  await publish(origin, 'orchard.txt', bytes)
  const m = volunteer()
  let seal
  const grant = { id, bytes: bytes.length, redistribute: false }
  await session(url + '/first', async (room, peer) => {
    await room.announce(catalog([]))
    await room.wait((s) => s?.items.length === 1)
    assert(!room.snapshot.pageSource)
    assert.equal(await m.sync(room, peer, true), null)
    await settings(origin, 'Publish')
    await room.wait((s) => s.pageSource)
    // Catalogs arrive before the coalesced proof publication. Keep the last
    // valid base and try at most three more times while waiting for that change.
    const pull = async (total) => {
      for (let i = 0; i < 4; i++) {
        if (i) await delay(400)
        const result = await m.sync(room, peer, true)
        if (result?.total === total) return result
      }
      throw Error('page did not converge')
    }
    assert.equal(await m.sync(room, peer, false), null)
    const full = await pull(1)
    console.log('full', full)
    assert(full.total === 1 && !full.delta)
    await publish(origin, 'second.txt', Buffer.from('Metadata only.'))
    await room.wait((s) => s.items.length === 2)
    const delta = await pull(2)
    console.log('delta', delta)
    assert(delta.total === 2 && delta.changed === 1 && delta.delta)
    await assert.rejects(m.copy(room, id, grant), assert.AssertionError)
    grant.redistribute = true
    assert.equal(await m.copy(room, id, grant), id)
    console.log('authorized copy', id, bytes.length)
    await row(origin, id).locator('.title').click()
    await origin.click('#toggle')
    await origin.waitForSelector('#details', { state: 'hidden' })
    await room.wait((s) => s.items.length === 1 && s.items[0].id !== id)
    const removal = await pull(1)
    console.log('origin withdrawal', removal)
    assert(removal.delta && removal.changed === 0 && removal.generation > delta.generation)
    seal = removal.seal
  })
  await origin.close()
  const dest = await open('/reader')
  await settings(dest, 'Cache', 'Serve')
  await session(url + '/second', async (room) => {
    await m.offer(room, true)
    await room.wait((s) => s?.pageCache)
    await room.wait(() => m.echoed() > 0)
    console.log('browser echoed the original seal after origin departure')
    await row(dest, id).waitFor()
    assert(!(await row(dest, hash(Buffer.from('Metadata only.'))).count()))
    for (const [width, lang, text] of [
      [320, 'vi', /Thông tin do nguồn/],
      [768, 'en', /Details supplied by a source/],
    ]) {
      await dest.setViewportSize({ width, height: 820 })
      await dest.selectOption('#language', lang)
      await row(dest, id).locator('.title').click()
      assert.match(await dest.textContent('#descriptionSource'), text)
      assert(await dest.locator('#details').evaluate((el) => el.scrollWidth <= el.clientWidth))
      await dest.click('#details [data-close]')
      console.log('details', width, lang)
    }
    await row(dest, id).locator('.primary').click()
    assert(!(await dest.isChecked('#reseed')))
    const [download] = await Promise.all([dest.waitForEvent('download'), dest.click('#download')])
    assert.equal(hash(await readFile(await download.path())), id)
    m.withdraw()
    await m.offer(room, true)
    await dest.waitForFunction(
      (k) =>
        globalThis.document.querySelector('tr[data-id="' + k + '"] .seed')?.textContent === '0',
      id,
    )
    await row(dest, id).locator('.title').click()
    assert.match(await dest.textContent('#descriptionSource'), /Local copy/)
    assert.match(await dest.textContent('#toggle'), /I have permission/)
    console.log('PASS fresh reader verified handoff, withdrawal preserved private copy', id)
    m.clear()
  })
  // A new participant can retrieve the still-live page from the browser
  // without the source, the first mirror or its private file grant.
  await session(url + '/rejoin', async (room) => {
    await room.announce(catalog([]))
    await room.wait((s) => s?.pageServe)
    const page = await room.ask('indexSync', [0, ''])
    assert.equal(page?.[1].id, seal)
    assert.equal(page[6].length, 1)
    assert.equal(page[6][0][0].id, hash(Buffer.from('Metadata only.')))
    console.log('PASS fresh session retrieved original seal', seal)
    const expires = Math.min(page[1].created_at, page[6][0][1].created_at) * 1000 + 60000
    await delay(Math.max(0, expires - Date.now() + 60))
    assert.equal(await room.ask('indexSync', [0, '']), null)
    console.log(
      'PASS expiry',
      new Date(expires).toISOString(),
      Date.now() - expires,
      'ms past deadline',
    )
  })
}
