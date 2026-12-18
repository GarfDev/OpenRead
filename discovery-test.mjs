// Three real Chrome instances with a synthetic book and isolated signaling.
// Only B can reach both community peers. A and C can join an invitation room.
import { build } from 'esbuild'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { privateRelay } from './private-relay.mjs'
const dir = await mkdtemp(join(tmpdir(), 'openread-search-'))
const relay = await privateRelay((from, to) => from === 'b' || to === 'b')
const { errors } = relay
const fixture = 'scan-01.txt'
const title = 'Two hops through the orchard'
const bytes = Buffer.from('Synthetic fixture. '.repeat(34000))
async function open(name) {
  const page = await relay.open(name)
  page.setDefaultTimeout(45000)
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
  })
  const html = (await readFile('index.html', 'utf8')).replace(
    '<!--bundle-->',
    () => '<script>' + text.replaceAll(/<\/script/gi, '<\\/script') + '</script>',
  )
  await writeFile(join(dir, 'app.html'), html)
  const [a, b] = await Promise.all([open('a'), open('b')])
  await a.locator('#network').filter({ hasText: '1 peer' }).waitFor()
  const c = await open('c')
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
  assert.equal(relay.introductions.size, 0)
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
  assert(relay.introductions.has('a>c') && relay.introductions.has('c>a'))
  await volunteer(b, false)
  await a.waitForSelector('#searchScope', { state: 'hidden' })
  assert.deepEqual(errors, [])
  console.log('PASS direct transfer after introduction, exact bytes, opt-out')
} finally {
  await relay.close()
  await rm(dir, { recursive: true, force: true })
}
