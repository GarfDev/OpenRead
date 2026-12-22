// Three real Chrome instances with synthetic books and isolated signaling.
// Only B can reach both community peers. A and C can join an invitation room.
import { build } from 'esbuild'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { covers, ROUTING_BYTES } from '../../apps/web/peer-index.js'
import { privateRelay } from '../fixtures/private-relay.mjs'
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
async function checkRoute(page, query, positive) {
  const mask = await page.waitForFunction(
    ({ positive, size }) => {
      const [bridge] = globalThis.testPeers.values()
      if (globalThis.testPeers.size !== 1 || !bridge.volunteer || !bridge.indexed) return
      const bits = bridge.coverage
      if (bits?.length === size && bits.some(Boolean) === positive) return [...bits]
    },
    { positive, size: ROUTING_BYTES },
  )
  assert.equal(covers(await mask.jsonValue(), query), positive)
}
async function publish(c, b, name, title, buffer) {
  await c.click('#add')
  await c.setInputFiles('#file', { name, mimeType: 'text/plain', buffer })
  await c.fill('#bookTitle', title)
  await c.fill('#bookAuthor', 'Test Author')
  await c.check('#rights')
  await c.click('#publish')
  await b.locator('#rows').filter({ hasText: name }).waitFor()
}
async function download(a, match, name, title, bytes) {
  assert.equal(relay.introductions.size, 0)
  await match.locator('.primary').click()
  assert((await a.textContent('#ask')).includes(title))
  assert.equal(await a.textContent('#downloadName'), 'File name · ' + name)
  try {
    const [file] = await Promise.all([
      a.waitForEvent('download', { timeout: 65000 }),
      a.click('#download'),
    ])
    assert.equal(file.suggestedFilename(), name)
    assert.deepEqual(await readFile(await file.path()), bytes)
  } catch (e) {
    console.log(await a.textContent('#jobStatus'), errors)
    throw e
  }
  assert(relay.introductions.has('a>c') && relay.introductions.has('c>a'))
  relay.introductions.clear()
}
try {
  const {
    outputFiles: [{ text }],
  } = await build({
    entryPoints: ['apps/web/app.js'],
    bundle: true,
    write: false,
    plugins: [
      {
        name: 'stale-shard-fixture',
        setup(build) {
          // Only the test bundle exposes received routing state and overrides C's
          // advertised shard assignment. Search, indexing and transfers run as shipped.
          build.onLoad({ filter: /peer-network\.js$/ }, async ({ path }) => {
            const source = await readFile(path, 'utf8')
            assert(
              source.includes('const direct = new Map()') &&
                source.includes('shards: masks.get(id)'),
            )
            return {
              contents: source
                .replace(
                  'const direct = new Map()',
                  'const direct = globalThis.testPeers = new Map()',
                )
                .replace(
                  'shards: masks.get(id)',
                  "shards: globalThis.staleShards ? '0'.repeat(64) : masks.get(id)",
                )
                .replace(
                  'message.textShards = textMasks.get(id)',
                  "message.textShards = globalThis.staleShards ? '0'.repeat(64) : textMasks.get(id)",
                ),
            }
          })
        },
      },
    ],
  })
  const html = (await readFile('apps/web/index.html', 'utf8')).replace(
    '<!--bundle-->',
    () => '<script>' + text.replaceAll(/<\/script/gi, '<\\/script') + '</script>',
  )
  await writeFile(join(dir, 'app.html'), html)
  const [a, b] = await Promise.all([open('a'), open('b')])
  await a.locator('#network').filter({ hasText: '1 peer' }).waitFor()
  const c = await open('c')
  await b.locator('#network').filter({ hasText: '2 peers' }).waitFor()
  await publish(c, b, fixture, title, bytes)
  const match = a.locator('#rows tr').filter({ hasText: fixture })
  assert.equal(await match.count(), 0)
  await checkRoute(a, 'test author', true)
  await a.fill('#query', 'test author')
  await match.waitFor()
  await volunteer(c, false)
  await match.waitFor({ state: 'hidden' })
  await volunteer(c, true)
  await b.waitForFunction(
    (file) =>
      [...globalThis.testPeers.values()].some(
        (p) => p.volunteer && [...p.books.values()].some((book) => book.name === file),
      ),
    fixture,
  )
  await checkRoute(a, 'through the orchard', true)
  await a.fill('#query', 'through the orchard')
  await match.waitFor()
  console.log('PASS two-hop search with both volunteers, no direct catalog entry')
  await download(a, match, fixture, title, bytes)
  console.log('PASS direct transfer after introduction, exact bytes')

  // Model an out-of-date shard assignment. C still shares both books, but B
  // receives no shards, so its real routing bitmap and postings are empty.
  await a.fill('#query', '')
  const second = 'scan-02.txt'
  const secondTitle = 'Marigold lantern · Đất nước'
  const secondBytes = Buffer.from('Second synthetic fixture. '.repeat(26000))
  await c.evaluate(() => {
    globalThis.staleShards = true
  })
  await publish(c, b, second, secondTitle, secondBytes)
  await b.waitForFunction(
    (file) =>
      [...globalThis.testPeers.values()].some(
        (p) =>
          p.volunteer &&
          p.shards === '0'.repeat(64) &&
          p.textShards === '0'.repeat(64) &&
          [...p.books.values()].some((book) => book.name === file),
      ),
    second,
  )
  await checkRoute(a, 'marigold', false)
  const fallback = a.locator('#rows tr').filter({ hasText: second })
  assert.equal(await fallback.count(), 0)
  await a.fill('#query', 'NUOC marigold author')
  await fallback.waitFor({ timeout: 10000 })
  // The previous transfer was unmetered. The ticket and a direct reader now share one budget.
  await c.click('#manageHosts')
  await c.locator('#contributionEnabled').waitFor({ state: 'attached' })
  await c.click('#contributionPanel summary')
  await c.waitForFunction(() => !globalThis.document.querySelector('#contributionEnabled').disabled)
  assert.equal(await c.isChecked('#contributionEnabled'), false)
  assert.match(await c.textContent('#contributionUsage'), /0 B reserved/)
  await c.check('#contributionEnabled')
  await c.fill('#contributionDaily', '1')
  await c.fill('#contributionRate', '256')
  await c.click('#saveHosts')
  await c.waitForSelector('#hosts', { state: 'hidden' })
  await download(a, fallback, second, secondTitle, secondBytes)
  console.log('PASS stale negative routing mask, fallback to C via B, exact bytes')
  const remaining = Buffer.alloc(1024 * 1024 - secondBytes.length, 97)
  const last = 'last.txt'
  await publish(c, b, last, 'Last piece', remaining)
  await b.locator('#rows tr').filter({ hasText: last }).locator('.primary').click()
  const [direct] = await Promise.all([b.waitForEvent('download'), b.click('#download')])
  assert.deepEqual(await readFile(await direct.path()), remaining)
  const over = 'extra.txt'
  await publish(c, b, over, 'Extra byte', Buffer.from('x'))
  let leaked = false
  b.on('download', () => {
    leaked = true
  })
  await b.locator('#rows tr').filter({ hasText: over }).locator('.primary').click()
  await b.click('#download')
  await c.locator('#notice').filter({ hasText: 'Upload paused' }).waitFor()
  await c.click('#manageHosts')
  await c.waitForFunction(() => !globalThis.document.querySelector('#contributionEnabled').disabled)
  assert.equal(await c.isChecked('#contributionEnabled'), true)
  assert.match(await c.textContent('#contributionUsage'), /1,048,576 B reserved/)
  assert.equal(leaked, false)
  console.log('PASS ticket + direct = 1048576 B, next byte refused')
  await volunteer(b, false)
  await a.waitForFunction(
    () =>
      globalThis.testPeers.size === 1 && [...globalThis.testPeers.values()][0].volunteer === false,
  )
  await a.waitForSelector('#searchScope', { state: 'hidden' })
  assert.deepEqual(errors, [])
  console.log('PASS intermediary opt-out')
} finally {
  await relay.close()
  await rm(dir, { recursive: true, force: true })
}
