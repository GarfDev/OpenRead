// Use a real host under a deliberately small descriptor budget. All bytes are generated here.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { chromium, webkit } from 'playwright-core'
import { MAX_FILE_BYTES, CHUNK } from '../../apps/web/swarm.js'

const dir = await mkdtemp(join(tmpdir(), 'openread-large-'))
const filename = 'Synthetic scan.pdf'
const path = join(dir, filename)
const binary = process.env.OPENREAD_HOST || './apps/host/target/release/openread-host'
let child
async function digest(path) {
  const hash = createHash('sha256')
  for await (const data of createReadStream(path)) hash.update(data)
  return hash.digest('hex')
}

async function browserCheck(engine, origin, id) {
  const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {})
  try {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(120000)
    await page.routeWebSocket('**/*', (socket) => socket.close())
    const queries = [],
      manifests = [],
      pages = []
    page.on('request', (req) => {
      const path = new URL(req.url()).pathname
      if (path.endsWith('/search')) queries.push(req.postData())
      if (path.includes('/manifest/')) manifests.push(path)
      if (path.includes('/catalog')) pages.push(path)
    })
    const stream = '**/openread/v2/catalog-stream'
    const hold = Promise.withResolvers()
    await page.route(
      stream,
      async (route) => {
        await hold.promise
        await route.continue()
      },
      { times: 1 },
    )
    await page.goto(origin)
    await page.locator('#catalogProgress').filter({ hasText: '1 / 21' }).waitFor()
    assert.equal(await page.isVisible('#total'), false)
    assert.equal(await page.locator('#rows tr[data-id]').count(), 0)
    hold.resolve()
    await page.locator('#pageNumber').filter({ hasText: '1 / 11' }).waitFor()
    assert.deepEqual(pages, ['/openread/v2/catalog', '/openread/v2/catalog-stream'])
    assert.equal(await page.locator('#rows tr[data-id]').count(), 100)
    assert.equal(await page.isVisible('#catalogProgress'), false)
    assert.equal(await page.isVisible('#total'), true)
    await page.click('#nextPage')
    assert.equal(await page.textContent('#pageNumber'), '2 / 11')
    await page.click('#prevPage')
    await page.fill('#query', 'bo')
    await page.fill('#query', 'book-')
    await page.locator('#pageNumber').filter({ hasText: '1 / 10' }).waitFor()
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/search')),
      page.fill('#query', 'Synthetic scan'),
    ])
    assert.deepEqual(queries, ['synthetic scan'])
    assert.equal(pages.length, 2)
    const row = page.locator('tr[data-id="' + id + '"]')
    await row.waitFor()
    await page.fill('#query', '')
    await page.fill('#query', 'Synthetic scan')
    await row.waitFor()
    await row.locator('.primary').click()
    assert.deepEqual(queries, ['synthetic scan'])
    assert.deepEqual(manifests, [])
    // Stop before piece zero and reload without the search. Resume by digest.
    await page.route('**/openread/v1/pieces/**', (route) => route.abort())
    await Promise.all([page.waitForRequest('**/openread/v1/pieces/**'), page.click('#download')])
    await page.unroute('**/openread/v1/pieces/**')
    const [download] = await Promise.all([page.waitForEvent('download'), page.reload()])
    assert(queries.includes(id))
    assert.equal(await digest(await download.path()), id)
    assert.deepEqual(manifests, ['/openread/v2/manifest/' + id])
    await page.locator('#jobStatus').filter({ hasText: 'SHA-256 verified' }).waitFor()
    // A failed stream must not leave the initial 50 books as the whole catalog.
    await page.route(stream, (route) => route.abort(), { times: 1 })
    await page.reload()
    await page.locator('#pageNumber').filter({ hasText: '1 / 11' }).waitFor()
    assert(pages.includes('/openread/v2/catalog/20'))
    assert.deepEqual(errors, [])
    console.log(engine.name(), 'PASS 250 MiB, correct SHA-256, no browser errors')
  } finally {
    await browser.close()
  }
}

try {
  for (let i = 0; i < 1000; i++)
    await writeFile(join(dir, 'book-' + i + '.txt'), 'Book number ' + i)
  const pdf = await open(path, 'w')
  try {
    await pdf.write(Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n'))
    const end = Buffer.from('\n%%EOF')
    await pdf.write(end, 0, end.length, MAX_FILE_BYTES - end.length)
  } finally {
    await pdf.close()
  }
  const id = await digest(path)
  const tooLarge = await open(join(dir, 'oversize.pdf'), 'w')
  await tooLarge.truncate(MAX_FILE_BYTES + 1)
  await tooLarge.close()
  child = spawn(
    '/bin/sh',
    [
      '-c',
      'ulimit -n 64 && exec "$@"',
      'host',
      binary,
      '--no-discovery',
      '--share',
      dir,
      '--listen',
      '127.0.0.1:0',
      '--scan-seconds',
      '10',
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  let origin
  for await (const line of createInterface({ input: child.stdout })) {
    if (line.startsWith('Listening on ')) {
      origin = new URL(line.slice(13)).origin
      break
    }
  }
  assert(origin)
  const base = origin + '/openread/v1'
  let count = 0
  const ids = new Set()
  for (let page = 0; page < 21; page++) {
    const data = await (await fetch(base + '/catalog/' + page)).json()
    assert.equal(data.page, page)
    assert.equal(data.pages, 21)
    for (const book of data.books) {
      ids.add(book.id)
      if (book.id === id) assert.equal(book.parts.length, MAX_FILE_BYTES / CHUNK)
    }
    count += data.books.length
  }
  const compact = origin + '/openread/v2'
  assert(!(await (await fetch(compact + '/catalog')).json()).books.some((b) => b.id === id))
  const hits = await (await fetch(compact + '/search', { method: 'POST', body: 'book-' })).json()
  assert.equal(hits.books.length, 50)
  assert(hits.books.every((b) => !b.parts))
  assert.equal(count, 1001)
  assert.equal(ids.size, count)
  assert(ids.has(id))
  assert.equal((await fetch(base + '/catalog/21')).status, 404)
  console.log('PASS 1,001 books under 64 file descriptors across 21 pages')
  await browserCheck(chromium, origin, id)
  if (process.env.OPENREAD_WEBKIT) await browserCheck(webkit, origin, id)
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, 'exit')
    child.kill('SIGTERM')
    await exit
  }
  await rm(dir, { recursive: true, force: true })
}
