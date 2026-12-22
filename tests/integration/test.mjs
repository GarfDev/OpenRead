/* global document, innerWidth, window */
import { privateRelay } from '../fixtures/private-relay.mjs'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { randomBytes, createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const temp = await mkdtemp(join(tmpdir(), 'openread-'))
const path = join(temp, 'test.html')
const html = await readFile('OpenRead.html', 'utf8')
assert(html.includes('openread-p2p-v3'))
await writeFile(path, html.replaceAll('openread-p2p-v3', randomUUID()))
const relay = await privateRelay()
const errors = relay.errors
const bytes = Buffer.from(randomBytes(2097159).toString('hex').slice(0, 2097159))
const id = createHash('sha256').update(bytes).digest('hex')
const row = 'tr[data-id="' + id + '"]'
const wait = (p, sel, value, timeout = 30000) =>
  p.waitForFunction(([s, v]) => document.querySelector(s)?.textContent.includes(v), [sel, value], {
    timeout,
  })
async function open(n) {
  const p = await relay.page(chromium, n, {
    viewport: { width: n === 2 ? 390 : 1100, height: 850 },
  })
  if (n === 2) await p.context().setOffline(true)
  await p.goto(pathToFileURL(path).href)
  await wait(p, '#total', '0 books')
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.equal(await p.locator('#connect').count(), 0)
  if (n === 2) {
    await wait(p, '#network', 'Offline')
    await p.context().setOffline(false)
  }
  return p
}
async function seed(p) {
  await p.click('#add')
  await p.setInputFiles('#file', {
    name: 'P2P network test.md',
    mimeType: 'application/octet-stream',
    buffer: bytes,
  })
  await p.click('#publish')
  await wait(p, '#problem', 'permission')
  await p.selectOption('#bookGenre', 'Công nghệ')
  await p.fill('#published', '2024-02-29')
  await p.check('#rights')
  await p.click('#publish')
  await p.waitForSelector('#upload', { state: 'hidden' })
}
async function get(p, reseed) {
  await p.click(row + ' .primary')
  if (reseed) await p.check('#reseed')
  const [download] = await Promise.all([p.waitForEvent('download'), p.click('#download')])
  await wait(p, '#jobStatus', 'SHA-256 verified')
  assert.equal(download.suggestedFilename(), 'P2P network test.md')
  assert.deepEqual(await readFile(await download.path()), bytes)
  console.log(await p.textContent('#jobStatus'))
}
let pages = []
try {
  pages = await Promise.all([0, 1, 2].map(open))
  const [a, b, c] = pages
  await Promise.all(pages.map((p) => wait(p, '#network', '2 peer', 50000)))
  console.log('Connected', await Promise.all(pages.map((p) => p.textContent('#network'))))
  await seed(a)
  await wait(b, row + ' .seed', '1')
  await seed(b)
  await wait(c, row + ' .seed', '2')
  assert.equal(await c.locator(row).count(), 1)
  await a.click('#add')
  await a.setInputFiles('#file', {
    name: 'Orchard.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Second synthetic title'),
  })
  await a.check('#rights')
  await a.click('#publish')
  await wait(c, '#rows', 'Orchard')
  await c.setViewportSize({ width: 1050, height: 850 })
  await c.screenshot({ path: 'preview.png', fullPage: true })
  await c.selectOption('#theme', 'dark')
  await c.screenshot({ path: 'dark.png', fullPage: true })
  await c.setViewportSize({ width: 390, height: 844 })
  await c.click('#filterToggle')
  await c.selectOption('#genre', 'Công nghệ')
  await c.selectOption('#status', 'hot')
  await c.selectOption('#release', 'range')
  await c.fill('#from', '2024-02-29')
  await c.fill('#until', '2024-02-29')
  assert.equal(await c.locator('tbody tr').count(), 1)
  await c.selectOption('#status', 'rare')
  assert.equal(await c.locator('tbody tr').count(), 0)
  await c.click('#reset')
  await c.fill('#query', 'network test')
  assert.equal(await c.locator('tbody tr').count(), 1)
  await c.selectOption('#type', 'TXT')
  assert.equal(await c.locator('tbody tr').count(), 0)
  await c.selectOption('#type', 'MD')
  await get(c, true)
  assert.match(await c.textContent('#jobStatus'), /9 pieces from 2 sources/)
  await wait(a, row + ' .seed', '3')
  await c.click(row + ' .title')
  assert((await c.textContent('#hash')).includes(id))
  const [file] = await Promise.all([c.waitForEvent('download'), c.click('#save')])
  assert.deepEqual(await readFile(await file.path()), bytes)
  await c.waitForSelector('#details', { state: 'hidden' })
  console.log('PASS byte exact', bytes.length, id)
  await c.reload()
  await wait(c, row + ' small', 'Seeding')
  await wait(c, row + ' .seed', '3', 50000)
  await c.context().setOffline(true)
  await wait(c, '#network', 'Offline')
  await wait(c, row + ' small', 'Ready to seed')
  await wait(a, row + ' .seed', '2')
  await c.context().setOffline(false)
  await wait(c, '#network', '2 peer', 50000)
  await wait(a, row + ' .seed', '3')
  await wait(c, row + ' .seed', '3')
  console.log('PASS automatic reconnect and seed announcement after an outage')
  assert.match(await c.textContent(row), /2024-02-29/)
  assert.match(await c.textContent(row), /Technology/)
  await c.click(row + ' .title')
  await c.click('#remove')
  await wait(c, row + ' .seed', '2')
  for (const p of [a, b]) {
    await p.click(row + ' .title')
    await p.click('#toggle')
  }
  await wait(c, row + ' small', 'Waiting for sources')
  assert.equal(await c.locator(row + ' .primary').count(), 0)
  console.log('PASS persistence, opt-in reseeding and no sources')
  // Give B a head start, then delay just its second batch at A.
  // C must see only A until B passes the full-file checks.
  await b.click(row + ' .title')
  await b.click('#remove')
  await a.click(row + ' .title')
  await a.click('#toggle')
  await wait(b, row + ' .seed', '1')
  await a.evaluate(() => {
    const slice = File.prototype.slice
    let calls = 0
    const gate = new Promise((resolve) => {
      window.release = resolve
    })
    File.prototype.slice = function (...args) {
      const blob = slice.apply(this, args)
      if (++calls > 4 && calls <= 8) {
        const read = blob.arrayBuffer.bind(blob)
        blob.arrayBuffer = async () => {
          await gate
          return read()
        }
      }
      return blob
    }
  })
  await b.click(row + ' .primary')
  await b.check('#reseed')
  await b.click('#download')
  await wait(b, '#jobStatus', '4/9', 8000)
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.equal(await c.textContent(row + ' .seed'), '1')
  assert.doesNotMatch(await c.textContent(row + ' small'), /partial sources/i)
  assert.equal(await b.isVisible('#cancel'), true)
  console.log('PASS no redistribution before full-file checks')
  await a.evaluate(() => window.release())
  await wait(b, '#jobStatus', 'SHA-256 verified')
  await wait(c, row + ' .seed', '2')
  await get(c, false)
  await b.click(row + ' .title')
  await b.click('#toggle')
  await b.waitForSelector('#details', { state: 'hidden' })
  await b.reload()
  await wait(b, row + ' small', 'Downloaded')
  assert.deepEqual(errors, [])
} finally {
  for (const p of pages)
    console.log(
      await p
        .evaluate(() =>
          ['network', 'notice', 'jobStatus', 'stats'].map(
            (id) => document.getElementById(id).textContent,
          ),
        )
        .catch(() => []),
    )
  await relay.close()
  await rm(temp, { recursive: true, force: true })
}
