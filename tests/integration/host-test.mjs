import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile, readFile, symlink, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { readCatalog, CHUNK } from '../../apps/web/swarm.js'
const temp = await mkdtemp(join(tmpdir(), 'openread-web-seed-'))
const children = []
const filename = 'Phiên bản thử.md'
const bytes = Buffer.from(
  randomBytes(8 * CHUNK + 3)
    .toString('hex')
    .slice(0, 8 * CHUNK + 3),
)
const id = createHash('sha256').update(bytes).digest('hex')
const row = 'tr[data-id="' + id + '"]'
const binary = process.env.OPENREAD_HOST || './apps/host/target/debug/openread-host'
const html = await readFile('OpenRead.html', 'utf8')
let browser
async function host(dir = temp, ...args) {
  const child = spawn(
    binary,
    ['--no-discovery', '--share', dir, '--listen', '127.0.0.1:0', '--scan-seconds', '2', ...args],
    {
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  )
  children.push(child)
  for await (const line of createInterface({ input: child.stdout })) {
    if (line.startsWith('Listening on ')) return { child, origin: new URL(line.slice(13)).origin }
  }
  throw Error('Host failed to start')
}
async function testLargeReplicas(dir) {
  const servers = []
  const origins = []
  try {
    for (let source = 0; source < 6; source++) {
      const books = Array.from({ length: source === 5 ? 2051 : 1 }, (_, i) => ({
        name: 'Neighbor ' + source + ' book ' + i + '.txt',
        id: (i + 1).toString(16).padStart(64, '0'),
        size: 1,
      }))
      const hash = createHash('sha256')
      for (const book of books) hash.update(book.id).update(book.name).update('\0')
      const revision = hash.digest('hex')
      const server = createServer((req, res) => {
        assert.equal(req.method, 'GET')
        const page = Number(req.url.split('/').at(-1)) || 0
        res.end(
          JSON.stringify({
            version: 2,
            revision,
            page,
            pages: Math.ceil(books.length / 50),
            books: books.slice(page * 50, page * 50 + 50),
          }),
        )
      })
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      servers.push(server)
      origins.push('http://127.0.0.1:' + server.address().port)
    }
    const index = await host(dir, ...origins.flatMap((origin) => ['--index-peer', origin]))
    const search = async (body, suffix = '') =>
      (await fetch(index.origin + '/openread/v2/search' + suffix, { method: 'POST', body })).json()
    let results
    for (let i = 0; i < 100; i++) {
      results = await search('neighbor')
      if (results.moreNeighbors) break
      await sleep(150)
    }
    assert.equal(results.moreNeighbors, true)
    const last = await search('neighbor', '/1')
    assert.equal(last.moreNeighbors, false)
    assert.deepEqual(
      [...results.neighbors, ...last.neighbors].map((h) => h.origin),
      origins.toSorted(),
    )
    assert.equal((await search('book 2050.txt')).neighbors[0].origin, origins[5])
    if (browser) {
      const page = await browser.newPage()
      await page.routeWebSocket('**/*', (socket) => socket.close())
      await page.goto(index.origin)
      await page.fill('#query', 'neighbor')
      await page.getByRole('button', { name: /More matching hosts/ }).click()
      await page
        .getByRole('button', { name: 'Review host ' + last.neighbors[0].origin, exact: false })
        .waitFor()
      assert.equal(await page.getByRole('button', { name: /Review host/ }).count(), 6)
      await page.close()
    }
    await stop(index.child)
    console.log('PASS six origins, paged suggestions and title 2,051 in the sixth catalog')
  } finally {
    for (const server of servers) server.close()
  }
}

async function stop(child) {
  if (child.exitCode === null && child.signalCode === null) {
    const exit = once(child, 'exit')
    child.kill('SIGTERM')
    await exit
  }
}
try {
  const title = 'Vườn cây'
  await writeFile(join(temp, 'openread.json'), JSON.stringify({ [filename]: title }))
  await writeFile(join(temp, filename), bytes)
  await writeFile(join(temp, 'blocked.pdf'), 'MZ inert placeholder')
  await writeFile(join(temp, 'bad.exe.txt'), 'test')
  await writeFile(join(temp, '.hidden.txt'), 'not shared')
  await mkdir(join(temp, 'nested'))
  await writeFile(join(temp, 'nested', 'other.md'), 'not shared')
  await symlink(join(temp, '.hidden.txt'), join(temp, 'link.md'))
  const restricted = await host()
  const endpoint = restricted.origin + '/openread/v2/catalog'
  const local = await fetch(endpoint, { headers: { Origin: restricted.origin } })
  assert.equal(local.status, 200)
  assert.equal(local.headers.get('access-control-allow-origin'), null)
  for (const Origin of ['null', 'https://reader.example']) {
    assert.equal((await fetch(endpoint, { headers: { Origin } })).status, 403)
  }
  const [a, b] = await Promise.all([host(temp, '--public-http'), host(temp, '--public-http')])
  const cross = await fetch(a.origin + '/openread/v2/catalog', { headers: { Origin: 'null' } })
  assert.equal(cross.headers.get('access-control-allow-origin'), '*')
  console.log('PASS same-origin defaults and explicit public HTTP')
  const api = a.origin + '/openread/v1'
  const v2 = a.origin + '/openread/v2'
  const search = (body) => fetch(v2 + '/search', { method: 'POST', body })
  const summary = { id, name: filename, title, size: bytes.length }
  const firstPage = await (await fetch(v2 + '/catalog')).json()
  assert.deepEqual(firstPage.books, [summary])
  for (const query of ['BẢN THỬ', 'VƯỜN CÂY', id.toUpperCase()]) {
    const response = await search(query)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const result = await response.json()
    assert.equal(result.revision, firstPage.revision)
    assert.deepEqual(result.books, [summary])
  }
  assert.equal((await search('ab')).status, 400)
  assert.equal((await search('a'.repeat(1025))).status, 413)
  assert.equal((await fetch(v2 + '/manifest/' + 'a'.repeat(64))).status, 404)
  const res = await fetch(api + '/catalog')
  const payload = await res.json()
  assert.equal(payload.version, 1)
  assert.deepEqual(await (await fetch(v2 + '/manifest/' + id)).json(), payload.books[0])
  const catalog = readCatalog(payload)
  assert.equal(catalog.books.size, 1)
  assert.equal(catalog.books.get(id).name, filename)
  assert.equal(catalog.books.get(id).title, title)
  assert.equal((await fetch(a.origin + '/openread.json')).status, 404)
  assert.equal(
    (await fetch(api + '/catalog', { headers: { 'If-None-Match': res.headers.get('etag') } }))
      .status,
    304,
  )
  assert.equal(await (await fetch(a.origin + '/')).text(), html)
  assert.deepEqual(
    new Uint8Array(await (await fetch(api + '/pieces/' + id + '/8')).arrayBuffer()),
    new Uint8Array(bytes.subarray(8 * CHUNK)),
  )
  assert.equal(await (await fetch(a.origin + '/OpenRead.html')).text(), html)
  assert.equal((await fetch(api + '/pieces/' + id + '/9')).status, 404)
  assert.equal((await fetch(api + '/catalog', { method: 'POST' })).status, 405)
  assert.equal((await fetch(a.origin + '/other.md')).status, 404)
  console.log('PASS Rust catalog, read-only routes, ETag and standalone file')
  const replicaDir = join(temp, 'index')
  await mkdir(replicaDir)
  const replica = await host(replicaDir, '--index-peer', a.origin)
  const replicaApi = replica.origin + '/openread/v2'
  const waitForHints = async (query, expected) => {
    for (let i = 0; i < 40; i++) {
      const results = await (
        await fetch(replicaApi + '/search', { method: 'POST', body: query })
      ).json()
      assert.deepEqual(results.books, [])
      if (results.neighbors.length === expected) return results.neighbors
      await sleep(200)
    }
    assert.fail('Replica did not converge')
  }
  assert.deepEqual(await waitForHints('VƯỜN CÂY', 1), [{ origin: a.origin, book: summary }])
  assert.deepEqual(await waitForHints('BẢN THỬ', 1), [{ origin: a.origin, book: summary }])
  assert.deepEqual(await waitForHints(id, 1), [{ origin: a.origin, book: summary }])
  const indexPage = async () => await (await fetch(replicaApi + '/catalog')).json()
  const initial = await indexPage()
  assert.deepEqual(initial.books, [])
  assert.equal((await fetch(replicaApi + '/manifest/' + id)).status, 404)
  console.log('PASS Rust neighbor index, Unicode and digest lookup without proxying files')
  if (!process.env.OPENREAD_API_ONLY) {
    browser = await chromium.launch({ channel: 'chrome' })
    const page = await browser.newPage()
    const errors = []
    page.setDefaultTimeout(10000)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.routeWebSocket('**/*', (socket) => socket.close())
    let contacted = false
    page.on('request', (request) => {
      if (new URL(request.url()).origin === a.origin) contacted = true
    })
    await page.goto(replica.origin)
    await page.fill('#query', 'vườn cây')
    await page.locator('#moreHosts button').filter({ hasText: a.origin }).click()
    assert.equal(await page.inputValue('#hostAddresses'), a.origin)
    assert.equal(contacted, false)
    await page.click('#saveHosts')
    await page.waitForSelector(row)
    assert(contacted)
    assert.equal(await page.textContent(row + ' .title'), title)
    console.log('PASS a suggested origin receives no browser traffic until saved')
    await page.goto(a.origin)
    await page
      .locator(row + ' .seed')
      .filter({ hasText: '1' })
      .waitFor()
    await page.click('#manageHosts')
    await page.fill('#hostAddresses', b.origin)
    await page.click('#saveHosts')
    await page
      .locator(row + ' .seed')
      .filter({ hasText: '2' })
      .waitFor()
    await page.reload()
    await page
      .locator(row + ' .seed')
      .filter({ hasText: '2' })
      .waitFor()
    const origins = new Set()
    let stopped = false
    await page.route('**/openread/v1/pieces/**', async (route) => {
      const origin = new URL(route.request().url()).origin
      origins.add(origin)
      if (origin === b.origin && !stopped) {
        stopped = true
        await stop(b.child)
        return route.abort()
      }
      return route.continue()
    })
    await page.click(row + ' .primary')
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download')])
    assert.deepEqual(await readFile(await download.path()), bytes)
    assert.equal(download.suggestedFilename(), filename)
    assert.equal(origins.size, 2)
    await page.click('#manageHosts')
    await page.fill('#hostAddresses', '')
    await page.click('#saveHosts')
    await page
      .locator(row + ' .seed')
      .filter({ hasText: '1' })
      .waitFor()
    // A third-party host can advertise matching hashes for unsafe content.
    const fake = Buffer.from('MZ harmless test marker')
    const digest = createHash('sha256').update(fake).digest('hex')
    const record = { name: 'fake.pdf', id: digest, size: fake.length, parts: [digest] }
    let saved = false
    page.on('download', () => {
      saved = true
    })
    await page.route('**/openread/v2/catalog', (route) => route.fulfill({ status: 404 }))
    await page.route('**/openread/v1/catalog', (route) =>
      route.fulfill({ json: { version: 1, books: [record] } }),
    )
    await page.route('**/pieces/' + digest + '/0', (route) => route.fulfill({ body: fake }))
    await page.reload()
    const suspect = 'tr[data-id="' + digest + '"]'
    await page.click(suspect + ' .primary')
    await page.check('#reseed')
    await page.click('#download')
    await page.locator('#jobStatus').filter({ hasText: 'File blocked' }).waitFor()
    assert.equal(saved, false)
    assert.equal(await page.textContent(suspect + ' .seed'), '1')
    // Simulate an opted-in copy from an installation predating the checks.
    await page.evaluate(
      async ({ record, body }) => {
        const req = globalThis.indexedDB.open('openread-p2p-v3')
        await new Promise((resolve, reject) => {
          req.onerror = () => reject(req.error)
          req.onsuccess = () => {
            const tx = req.result.transaction('books', 'readwrite')
            tx.objectStore('books').put({ ...record, file: new Blob([body]), sharing: true })
            tx.oncomplete = resolve
            tx.onabort = () => reject(tx.error)
          }
        })
      },
      { record, body: fake.toString() },
    )
    await page.route('**/openread/v1/catalog', (route) =>
      route.fulfill({ json: { version: 1, books: [] } }),
    )
    await page.reload()
    await page.waitForSelector('html[data-ready=true]')
    assert.equal(await page.locator(suspect).count(), 0)
    console.log('PASS no save or reseed of hostile host data or untrusted saved files')
    assert.deepEqual(errors, [])
    console.log('PASS same-site discovery, saved host, failover and byte-exact download')
  }
  await writeFile(join(temp, 'openread.json'), JSON.stringify({ [filename]: 'New edition' }))
  const edited = await waitForHints('new edition', 1)
  assert.deepEqual(edited[0].book, { ...summary, title: 'New edition' })
  const revised = await (await fetch(v2 + '/catalog')).json()
  assert.equal(revised.revision, firstPage.revision)
  assert.equal(
    revised.revision,
    createHash('sha256').update(id).update(filename).update('\0').digest('hex'),
  )
  assert.notEqual(revised.titleRevision, firstPage.titleRevision)
  assert.deepEqual((await (await search('vườn cây')).json()).books, [])
  const edition = {
    author: 'An Nguyễn',
    isbn: '9780306406157',
    language: 'vi',
    publisher: 'NXB',
    year: 2025,
  }
  const details = { ...edition, title: 'New edition', isbn: '0-306-40615-2' }
  await writeFile(join(temp, 'openread.json'), JSON.stringify({ [filename]: details }))
  const named = await waitForHints('nguyễn', 1)
  assert.deepEqual(named[0].book.edition, edition)
  assert.equal((await waitForHints(edition.isbn, 1))[0].book.id, id)
  const detailed = await (await fetch(v2 + '/catalog')).json()
  assert.equal(detailed.titleRevision, revised.titleRevision)
  assert.match(detailed.editionRevision, /^[a-f0-9]{64}$/)
  assert.deepEqual((await (await search('nguyễn')).json()).books[0].edition, edition)
  console.log('PASS edition-only update, author and ISBN search on the host and its replica')
  await rm(join(temp, filename))
  assert.equal((await fetch(api + '/pieces/' + id + '/0')).status, 404)
  await writeFile(join(temp, 'new.txt'), 'new')
  await sleep(2600)
  assert.deepEqual((await (await search('bản thử')).json()).books, [])
  assert.equal((await (await search('new')).json()).books[0].name, 'new.txt')
  assert.deepEqual(
    (await (await fetch(api + '/catalog')).json()).books.map((b) => b.name),
    ['new.txt'],
  )
  await waitForHints(id, 0)
  const updated = await indexPage()
  assert.equal(updated.revision, initial.revision)
  assert.notEqual(updated.indexRevision, initial.indexRevision)
  console.log('PASS withdrawal and live rescan on both Rust peers')
  for (let i = 0; i < 55; i++) await writeFile(join(temp, 'file-' + i + '.txt'), 'New title ' + i)
  let first
  for (let i = 0; i < 25; i++) {
    await sleep(250)
    first = await (await fetch(api + '/catalog')).json()
    if (first.pages === 2 && (await (await fetch(api + '/catalog/1')).json()).books.length === 6)
      break
  }
  const last = await (await fetch(api + '/catalog/1')).json()
  assert.equal(first.books.length, 50)
  assert.equal(last.revision, first.revision)
  assert.equal(new Set([...first.books, ...last.books].map((b) => b.id)).size, 56)
  assert.equal((await fetch(api + '/catalog/2')).status, 404)
  await waitForHints(last.books.at(-1).id, 1)
  await stop(a.child)
  await waitForHints(last.books.at(-1).id, 0)
  console.log('PASS 56 distinct files across two matching pages and replica eviction on disconnect')
  await testLargeReplicas(replicaDir)
} finally {
  await browser?.close()
  await Promise.all(children.map(stop))
  await rm(temp, { recursive: true, force: true })
}
