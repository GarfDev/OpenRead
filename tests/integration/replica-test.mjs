// Fresh Chrome profiles on a private relay. D and the isolated readers join after A exits.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { privateRelay } from '../fixtures/private-relay.mjs'

// A reader called only-X can talk to X, never to the other surviving seeds.
const relay = await privateRelay((a, b) =>
  a.startsWith('only-') || b.startsWith('only-') ? a === 'only-' + b || b === 'only-' + a : true,
)
const downloads = []
const name = 'replica-orchard.txt'
const bytes = Buffer.from(
  Array.from({ length: 32000 }, (_, i) => 'Synthetic orchard line ' + i + '\n').join(''),
)
const hash = (data) => createHash('sha256').update(data).digest('hex')
const id = hash(bytes)
const row = '#rows tr[data-id="' + id + '"]'
const replicas = '#hosts #replicaList [data-state]'
const control = Buffer.from('This second synthetic book has no replica approval.')
const unapproved = '#rows tr[data-id="' + hash(control) + '"]'

async function open(label) {
  const page = await relay.open(label)
  page.setDefaultTimeout(45000)
  page.on('download', () => downloads.push(label))
  if (label === 'a') console.log('Chrome', page.context().browser().version())
  await page.goto(new URL('../../OpenRead.html', import.meta.url).href)
  await page.waitForSelector('html[data-ready=true]')
  return page
}

async function seeds(page, count) {
  await page
    .locator(row + ' .seed')
    .filter({ hasText: new RegExp('^' + count + '$') })
    .waitFor()
}

async function publish(page, name, buffer) {
  await page.click('#add')
  await page.setInputFiles(
    '#file',
    typeof buffer === 'string' ? buffer : { name, mimeType: 'text/plain', buffer },
  )
  await page.check('#rights')
  await page.click('#publish')
  await page.waitForSelector('#upload', { state: 'hidden' })
}

async function consent(page, selector = row) {
  await page.click(selector + ' button.title')
  assert.equal(await page.isChecked('#replicaRights'), false)
  assert(await page.isDisabled('#replicaApprove'))
  await page.check('#replicaRights')
  await page.click('#replicaApprove')
}

async function approve(page, state = 'ready') {
  await page.click('#manageHosts')
  assert.equal(await page.locator(replicas).count(), 0)
  await page.click('#hosts [data-close]')
  await consent(page)
  await page.waitForSelector('#details', { state: 'hidden' })
  await page.click('#manageHosts')
  await page.waitForSelector('#hosts #replicaList [data-state="' + state + '"]')
  assert.equal(await page.locator(replicas).count(), 1)
  const label = await page.textContent(replicas)
  assert(label.includes(name))
  console.log('Estimated replica status', label.trim())
  assert(
    (await page.textContent('#replicaUsage')).includes(
      (bytes.length / 1024).toFixed(1) + ' KiB / 64 MiB',
    ),
  )
  // Check while the replica is live, before a reload or opt-out can clear storage.
  const stored = await page.evaluate(async () => {
    const values = [globalThis.localStorage, globalThis.sessionStorage]
    const read = (request) =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    for (const { name } of await globalThis.indexedDB.databases()) {
      const db = await read(globalThis.indexedDB.open(name))
      for (const store of db.objectStoreNames)
        values.push(await read(db.transaction(store).objectStore(store).getAll()))
      db.close()
    }
    return JSON.stringify(values)
  })
  assert(!stored.includes(id) && !stored.includes(name), 'Replica metadata persisted')
  await page.click('#hosts [data-close]')
  await page.click(unapproved + ' button.title')
  assert.equal(await page.isChecked('#replicaRights'), false, 'Approval leaked to another book')
  await page.click('#details [data-close]')
}

async function verify(page, label) {
  await page.click(row + ' .primary')
  assert.equal(await page.isChecked('#reseed'), false)
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#download')])
  assert.equal(file.suggestedFilename(), name)
  assert.equal(hash(await readFile(await file.path())), id)
  console.log('PASS SHA-256', label, id)
}

async function isolatedReader(label) {
  const reader = await open('only-' + label)
  await seeds(reader, 1)
  assert.match(await reader.textContent('#network'), /\b1 peer\b/)
  assert.equal(await reader.locator(unapproved).count(), 0)
  return reader
}

async function checkQuota(origin, standby) {
  // The approved standby reservation counts even before it receives bytes.
  const dir = await mkdtemp(join(tmpdir(), 'openread-quota-'))
  try {
    const path = join(dir, 'boundary.txt')
    const extra = Buffer.alloc(64 * 1024 * 1024 - bytes.length + 1, 0x61)
    const selector = '#rows tr[data-id="' + hash(extra) + '"]'
    await writeFile(path, extra)
    await publish(origin, 'boundary.txt', path)
    await consent(standby, selector)
    await standby.locator('#replicaError').filter({ hasText: /quota/ }).waitFor()
    assert.match(await standby.textContent('#replicaError'), /quota/)
    await standby.click('#details [data-close]')
    await standby.click('#manageHosts')
    assert.equal(await standby.locator(replicas).count(), 1)
    assert.equal(await standby.locator(replicas).getAttribute('data-state'), 'standby')
    await standby.click('#hosts [data-close]')
    assert.equal(await origin.textContent(selector + ' .seed'), '1')
    console.log(
      'PASS standby reservation plus',
      extra.length,
      'bytes exceeds 64 MiB by one, refused',
    )
    return selector
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function repairFromB(b) {
  const repair = await isolatedReader('b')
  const witness = await open('only-only-b')
  await witness
    .locator('#network')
    .filter({ hasText: /\b1 peer\b/ })
    .waitFor()
  assert.equal(await witness.locator(row).count(), 0)
  // Hold actual bulk frames on B. Release them only after consent was revoked.
  await b.evaluate(() => {
    const proto = globalThis.RTCDataChannel.prototype
    const send = proto.send
    const held = (globalThis.held = [])
    proto.send = function (data) {
      if (data.byteLength > 8192) held.push([this, data.slice(0)])
      else send.call(this, data)
    }
    globalThis.release = () => {
      proto.send = send
      let released = 0
      for (const [channel, data] of held.splice(0)) {
        if (channel.readyState !== 'open') continue
        send.call(channel, data)
        released += data.byteLength
      }
      return released
    }
  })
  await consent(repair)
  await repair.click('#manageHosts')
  await repair.waitForSelector('#replicaList [data-state="copying"]')
  await b.waitForFunction(() => globalThis.held.length > 0)
  assert.equal(await witness.locator(row).count(), 0, 'An incomplete copy was visible')
  await repair.click(replicas + ' button')
  await repair.waitForSelector(replicas, { state: 'detached' })
  const released = await b.evaluate(() => globalThis.release())
  assert(released > 0)
  assert.match(await repair.textContent('#replicaUsage'), /0 B \/ 64 MiB$/)
  await repair.click('#hosts [data-close]')
  assert.equal(await witness.locator(row).count(), 0)
  console.log('PASS revoked in flight, released', released, 'late RTC bytes, no visible replica')

  await consent(repair)
  await seeds(witness, 1)
  await verify(witness, 'repair from B alone after renewed consent')
  await repair.click('#manageHosts')
  await repair.click('#clearReplicas')
  await seeds(witness, 0)
  await repair.click('#hosts [data-close]')
  await witness.context().browser().close()
  await seeds(repair, 1)
  await verify(repair, 'B alone')
  await repair.context().browser().close()
}

async function reloadEmpty(page) {
  await page.reload()
  await page.waitForSelector('html[data-ready=true]')
  await page.click('#manageHosts')
  assert.equal(await page.locator(replicas).count(), 0)
  assert.equal(await page.locator(row).count(), 0, 'Replica restored as a local book')
}

try {
  const [a, b] = await Promise.all([open('a'), open('b')])
  await a.locator('#network').filter({ hasText: '1 peer' }).waitFor()
  const c = await open('c')
  await a.locator('#network').filter({ hasText: '2 peers' }).waitFor()
  await publish(a, 'control.txt', control)
  await publish(a, name, bytes)
  await Promise.all([seeds(b, 1), seeds(c, 1)])
  await approve(b)
  await seeds(c, 2)
  await approve(c)
  await seeds(a, 3)
  assert.equal(await a.textContent(unapproved + ' .seed'), '1')
  assert.deepEqual(downloads, [])
  console.log('PASS one original and two approved, ready replicas without automatic downloads')

  const standby = await open('standby')
  await seeds(standby, 3)
  await approve(standby, 'standby')
  const overQuota = await checkQuota(a, standby)
  assert.equal(await a.textContent(unapproved + ' .seed'), '1')
  await a.context().browser().close()
  await standby.click('#manageHosts')
  await standby.waitForSelector('#replicaList [data-state="ready"]')
  const d = await open('d')
  await seeds(d, 3)
  console.log('PASS approved standby repaired from surviving sources after original left')
  assert.equal(await d.locator(overQuota).count(), 0)
  for (const label of ['c', 'standby']) {
    const reader = await isolatedReader(label)
    await verify(reader, label + ' alone')
    await reader.context().browser().close()
  }
  await standby.click('#clearReplicas')
  await seeds(d, 2)
  assert.equal(await d.locator(unapproved).count(), 0)
  await verify(d, 'late reader after original exit')
  await repairFromB(b)
  assert.equal(relay.introductions.size, 0, 'a ticket bypassed the isolated reader topology')
  await seeds(d, 2)

  await b.click('#manageHosts')
  await b.click('#clearReplicas')
  await b.waitForSelector(replicas, { state: 'detached' })
  assert.match(await b.textContent('#replicaUsage'), /0 B \/ 64 MiB$/)
  await seeds(d, 1)
  // C still has a ready replica at reload. B has explicitly withdrawn its copy.
  await reloadEmpty(c)
  await seeds(d, 0)
  await reloadEmpty(b)
  assert.deepEqual(downloads, ['only-c', 'only-standby', 'd', 'only-only-b', 'only-b'])
  assert.deepEqual(relay.errors, [])
  console.log('PASS withdrawal, no replica restored on reload, only explicit reader downloads')
} finally {
  await relay.close()
}
