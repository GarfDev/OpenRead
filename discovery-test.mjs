// Three real Chrome instances with a synthetic book and isolated signaling.
// A only accepts B in its community list. B indexes C by default.
import { build } from 'esbuild'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
const dir = await mkdtemp(join(tmpdir(), 'openread-search-'))
const instances = []
const errors = []
const fixture = 'scan-01.txt'
const title = 'Two hops through the orchard'
const bytes = Buffer.from('Synthetic fixture. '.repeat(34000))
async function open(limit = false) {
  const browser = await chromium.launch({ channel: 'chrome' })
  instances.push(browser)
  const page = await browser.newPage()
  page.setDefaultTimeout(45000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript((limited) => {
    globalThis.limited = limited
  }, limit)
  await page.goto(pathToFileURL(join(dir, 'app.html')).href)
  await page.waitForSelector('html[data-ready=true]')
  return page
}
async function volunteer(page, enabled) {
  await page.click('#manageHosts')
  await page.setChecked('#volunteer', enabled)
  await page.click('#saveHosts')
}
try {
  const {
    outputFiles: [{ text }],
  } = await build({
    entryPoints: ['app.js'],
    bundle: true,
    write: false,
    plugins: [
      {
        name: 'limit-community',
        setup(build) {
          build.onLoad({ filter: /peer-network\.js$/ }, async ({ path }) => ({
            contents: (await readFile(path, 'utf8')).replace(
              'session.onPeerJoin(({ peerId }) => {',
              'session.onPeerJoin(({ peerId }) => { if (globalThis.limited && direct.size) return;',
            ),
          }))
        },
      },
    ],
  })
  const html = (await readFile('index.html', 'utf8'))
    .replace(
      '<!--bundle-->',
      () => '<script>' + text.replaceAll(/<\/script/gi, '<\\/script') + '</script>',
    )
    .replaceAll('openread-p2p-v3', randomUUID())
  await writeFile(join(dir, 'app.html'), html)
  const [a, b] = await Promise.all([open(true), open()])
  await a.locator('#network').filter({ hasText: '1 peer' }).waitFor()
  const c = await open()
  await b.locator('#network').filter({ hasText: '2 peers' }).waitFor()
  await c.click('#add')
  await c.setInputFiles('#file', { name: fixture, mimeType: 'text/plain', buffer: bytes })
  await c.fill('#bookTitle', title)
  await c.fill('#bookAuthor', 'Test Author')
  await c.check('#rights')
  await c.click('#publish')
  await b.locator('#rows').filter({ hasText: fixture }).waitFor()
  const match = a.locator('#rows tr').filter({ hasText: fixture })
  assert.equal(await match.count(), 0)
  await a.waitForSelector('#searchScope:visible')
  await a.fill('#query', 'test author')
  await match.waitFor()
  await volunteer(c, false)
  await match.waitFor({ state: 'hidden' })
  await volunteer(c, true)
  await b.waitForSelector('#searchScope:visible')
  await a.fill('#query', 'through the orchard')
  await match.waitFor()
  console.log('PASS two-hop search with both volunteers, no direct catalog entry')
  await match.locator('.primary').click()
  assert.match(await a.textContent('#ask'), /Two hops through the orchard/)
  assert.equal(await a.textContent('#downloadName'), 'File name · ' + fixture)
  const download = a.waitForEvent('download', { timeout: 65000 })
  await a.click('#download')
  try {
    const file = await download
    assert.equal(file.suggestedFilename(), fixture)
    assert.deepEqual(await readFile(await file.path()), bytes)
  } catch (e) {
    console.log(await a.textContent('#jobStatus'), errors)
    throw e
  }
  assert.deepEqual(errors, [])
  await volunteer(b, false)
  await a.waitForSelector('#searchScope', { state: 'hidden' })
  console.log('PASS direct transfer after introduction, exact bytes, opt-out')
} finally {
  await Promise.all(instances.map((b) => b.close()))
  await rm(dir, { recursive: true, force: true })
}
