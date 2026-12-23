// The reader already has a channel, but only a different peer has the requested file.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { privateRelay, launchChrome, isolatedPage } from '../fixtures/private-relay.mjs'

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const app = new URL('../../OpenRead.html', import.meta.url)
const mixed = process.argv.includes('--mixed')
const first = mixed ? new URL('../../OpenRead-1.0.1.html', import.meta.url) : app
if (mixed)
  assert.equal(
    hash(await readFile(first)),
    '6a9ee6a8990565936f95c7449d20ad2f7a3f8670eaa16f43f5deb7aa9ec2164f',
  )
let joined = false
const relay = await privateRelay((from, to) => {
  const peer = from === 'reader' ? to : to === 'reader' ? from : null
  return peer === 'first' || (joined && peer === 'source')
})
const browser = await launchChrome()
const bytes = Buffer.from('Loopback rejoin sample.\n'.repeat(14000))
const row = (data) => 'tr[data-id="' + hash(data) + '"]'
const book = row(bytes)
const other = Buffer.from('Only an unrelated book')
async function open(name, html = app) {
  const url = relay.url + '/' + name
  const p = await isolatedPage(browser, url, relay.errors)
  await p.context().grantPermissions(['microphone', 'local-network-access'])
  await p.goto(html.href + '#invite')
  await p.fill('#bootstrapUrl', url)
  await p.check('#bootstrapConsent')
  await Promise.all([p.waitForEvent('domcontentloaded'), p.click('#bootstrapApply')])
  await p.waitForSelector('html[data-ready=true]')
  return p
}
async function share(p, name, buffer) {
  await p.click('#add')
  await p.setInputFiles('#file', { name, buffer, mimeType: 'text/plain' })
  assert(!(await p.isChecked('#rights')))
  await p.check('#rights')
  await p.click('#publish')
  await p.waitForSelector('#upload', { state: 'hidden' })
}
try {
  console.log({ mixed, sha: hash(await readFile(app)) })
  const source = await open('source')
  await share(source, 'orchardneedle.txt', bytes)
  const neighbor = await open('first', first)
  await share(neighbor, 'other.txt', other)
  const reader = await open('reader')
  await reader.waitForSelector(row(other))
  const start = performance.now()
  await reader.fill('#query', 'orchardneedle')
  await reader.press('#query', 'Enter')
  // Restore after both warmup announcements. The initial socket stays open.
  await sleep(9000)
  assert.equal(await reader.locator(book).count(), 0)
  joined = true
  console.log('PASS first peer has no matching book, second route restored')
  await reader.waitForSelector(book + ' .primary:enabled', { timeout: 20000 })
  console.log('found after ms', Math.round(performance.now() - start))
  await neighbor.context().close()
  await reader.click(book + ' .primary')
  assert(!(await reader.isChecked('#reseed')))
  const [file] = await Promise.all([reader.waitForEvent('download'), reader.click('#download')])
  assert.equal(hash(await readFile(await file.path())), hash(bytes))
  await source.click(book + ' .title')
  await source.click('#toggle')
  await reader.waitForSelector(book + ' .seed:has-text("1")', { state: 'detached' })
  assert.equal(await reader.textContent(book + ' .seed'), '0')
  assert.deepEqual(relay.errors, [])
  console.log('PASS first peer departed, SHA-256 and withdrawal', bytes.length, hash(bytes))
} finally {
  await browser.close()
  await relay.close()
}
