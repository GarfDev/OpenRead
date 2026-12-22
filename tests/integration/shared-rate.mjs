// Two publishing tabs in the same storage area, each with its own reader and loopback relay.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isolateNetwork, launchChrome, privateRelay } from '../fixtures/private-relay.mjs'

const app = new URL('../../OpenRead.html', import.meta.url)
const sha = (b) => createHash('sha256').update(b).digest('hex')
const chunk = 262144
const browser = await launchChrome()
const errors = [],
  relays = []
const group = await browser.newContext({ locale: 'en-US', viewport: { width: 320, height: 720 } })
async function join(ctx, relayUrl) {
  await ctx.grantPermissions(['microphone', 'local-network-access'])
  const p = await ctx.newPage()
  p.setDefaultTimeout(15000)
  p.on('pageerror', (e) => errors.push(e.message))
  await p.route(/^https?:/, (r) => {
    errors.push('Unexpected HTTP')
    return r.abort()
  })
  await p.addInitScript(isolateNetwork, { relayUrl })
  await p.goto(app.href + '#invite')
  await p.fill('#bootstrapUrl', relayUrl)
  await p.check('#bootstrapConsent')
  await Promise.all([p.waitForEvent('domcontentloaded'), p.click('#bootstrapApply')])
  await p.waitForSelector('html[data-ready=true]')
  return p
}
async function share(p, bytes, title, author) {
  await p.click('#add')
  await p.setInputFiles('#file', { name: 'Chapter.txt', mimeType: 'text/plain', buffer: bytes })
  await p.fill('#bookTitle', title)
  await p.fill('#bookAuthor', author)
  assert(!(await p.isChecked('#rights')))
  await p.check('#rights')
  await p.click('#publish')
  await p.waitForSelector('#upload', { state: 'hidden' })
}
async function pair(i) {
  const relay = await privateRelay()
  relays.push(relay)
  const pub = await join(group, relay.url + '/pub')
  const peer = await join(await browser.newContext({ locale: 'en-US' }), relay.url + '/read')
  const bytes = Buffer.alloc(3 * chunk, 'Example data ' + i + '\n')
  const row = 'tr[data-id="' + sha(bytes) + '"]'
  return { pub, peer, row, bytes, relay }
}
async function settings(p) {
  await p.click('#manageHosts')
  if (!(await p.isVisible('#contributionRate'))) await p.click('#contributionPanel summary')
  await p.waitForSelector('#contributionEnabled:enabled')
  assert(
    await p.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  )
}
try {
  const pairs = await Promise.all([pair(1), pair(2)])
  const [{ pub: a, peer, row, bytes }, { pub: b }] = pairs
  await settings(a)
  assert(!(await a.isChecked('#contributionEnabled')))
  await a.check('#contributionEnabled')
  await a.fill('#contributionRate', '256')
  await a.fill('#contributionDaily', '2')
  await a.click('#saveHosts')
  await a.waitForSelector('#hosts', { state: 'hidden' })
  await settings(b)
  assert(await b.isChecked('#contributionEnabled'))
  assert.equal(await b.inputValue('#contributionRate'), '256')
  await b.click('#hosts [data-close]')
  for (const item of pairs) {
    await share(item.pub, item.bytes, 'Cây cam', 'Diệp')
    await item.peer.click(item.row + ' .primary:enabled')
    assert(!(await item.peer.isChecked('#reseed')))
  }
  const start = performance.now()
  const times = await Promise.all(
    pairs.map(async ({ peer, bytes }) => {
      const [file] = await Promise.all([peer.waitForEvent('download'), peer.click('#download')])
      assert.equal(sha(await readFile(await file.path())), sha(bytes))
      return Math.round(performance.now() - start)
    }),
  )
  const elapsed = Math.max(...times)
  assert(elapsed >= 5000 && elapsed < 14000)
  await settings(a)
  const charged = (await a.textContent('#contributionUsage')).replace(/\D/g, '')
  assert.equal(+charged, 6 * chunk)
  await a.click('#hosts [data-close]')
  console.log(
    JSON.stringify({
      sha: sha(await readFile(app)),
      times,
      bytes: 6 * chunk,
      charged,
      readers: 2,
      rate: chunk,
      burst: chunk,
    }),
  )
  await peer.click(row + ' .title')
  assert.match(await peer.textContent('#descriptionSource'), /Local copy/)
  await peer.click('#details [data-close]')
  const observer = await join(
    await browser.newContext({ locale: 'en-US', viewport: { width: 768, height: 1024 } }),
    pairs[0].relay.url + '/observe',
  )
  await observer.click(row + ' .title')
  assert.equal(await observer.textContent('#bookName'), 'Cây cam')
  await share(peer, bytes, 'Biển', 'Vân')
  await observer
    .locator('#descriptionSource')
    .filter({ hasText: 'describe this file differently' })
    .waitFor()
  await a.waitForFunction(
    (s) => globalThis.document.querySelector(s + ' .seed')?.textContent === '2',
    row,
  )
  await a.selectOption('#language', 'vi')
  await a.click(row + ' .title')
  assert.equal(await a.textContent('#bookName'), 'Cây cam')
  assert.match(await a.textContent('#info'), /Diệp/)
  assert.match(await a.textContent('#descriptionSource'), /trên máy.*khác/)
  await peer.click(row + ' .title')
  assert.match(await peer.textContent('#descriptionSource'), /local details.*differently/)
  await peer.click('#toggle')
  await a.locator('#descriptionSource').filter({ hasText: 'chưa xác nhận' }).waitFor()
  assert.equal(await a.textContent('#bookName'), 'Cây cam')
  await peer.click(row + ' .title')
  await peer.click('#toggle')
  await observer
    .locator('#descriptionSource')
    .filter({ hasText: 'describe this file differently' })
    .waitFor()
  await a.click('#toggle')
  await observer.locator('#descriptionSource').filter({ hasText: 'Listing changed' }).waitFor()
  await observer.click('#details [data-close]')
  await observer.fill('#query', 'bien diep')
  assert.equal(await observer.locator(row).count(), 0)
  await observer.fill('#query', 'bien van')
  await observer.click(row + ' .title')
  assert.equal(await observer.textContent('#bookName'), 'Biển')
  assert.match(await observer.textContent('#info'), /Vân/)
  console.log(
    'PASS third profile saw withdrawal, reopened the remaining edition, no cross-source match',
  )
  assert.deepEqual([...errors, ...relays.flatMap((r) => r.errors)], [])
  console.log('PASS same bytes, separate local titles, VI + EN conflict notes and live withdrawal')
} finally {
  await browser.close()
  await Promise.all(relays.map((r) => r.close()))
}
