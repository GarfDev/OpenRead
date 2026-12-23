// Synthetic Chrome reader and two real Rust hosts. Run with tests/fixtures/loopback.sb.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nativeRelay } from '../fixtures/native-relay.mjs'
import { isolatedPage, launchChrome } from '../fixtures/private-relay.mjs'

const count = 10000
const root = await mkdtemp(join(tmpdir(), 'openread-split-'))
const host = process.env.OPENREAD_HOST || 'apps/host/target/debug/openread-host'
const html = new URL('../../OpenRead.html', import.meta.url)
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const children = new Map()
const errors = []
const relay = await nativeRelay(errors)
let browser, page
const books = []
const isbn = '9780306406157'
async function generate(side) {
  const dir = join(root, side)
  await mkdir(dir)
  const entries = {}
  for (let i = 0; i < count; i++) {
    const name = side + i + '.txt'
    const text = 'Synthetic edition ' + side + ' ' + i
    const item = { side, i, name, id: hash(text) }
    const title =
      i === 0 ? 'Đất nước ' + side : i <= 110 ? 'Mùa phượng ' + side + i : 'Volume ' + side + i
    entries[name] = {
      title,
      ...(side === 'b' && i === 1 && { isbn: '9780140328721' }),
      ...(i === 0 && { isbn, author: 'Nguyễn Ngọc', year: side === 'a' ? 2021 : 2022 }),
    }
    books.push(item)
    await writeFile(join(dir, name), text)
  }
  await writeFile(join(dir, 'openread.json'), JSON.stringify(entries))
}
async function start(side) {
  const child = spawn(
    host,
    [
      '--share',
      join(root, side),
      '--listen',
      '127.0.0.1:0',
      '--p2p',
      '--relay',
      relay.url,
      '--scan-seconds',
      '5',
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  )
  children.set(side, child)
  await once(child, 'spawn')
}
async function stop(side) {
  const child = children.get(side)
  if (child.exitCode === null && child.signalCode === null) {
    const done = once(child, 'exit')
    child.kill('SIGTERM')
    await done
  }
  children.delete(side)
}
// Count real catalog pages and selective replies. No frames are modified or withheld.
function observe() {
  const audit = (globalThis.audit = [])
  const proto = globalThis.RTCPeerConnection.prototype
  const create = proto.createDataChannel
  proto.createDataChannel = function (label, ...args) {
    const dc = create.call(this, label, ...args)
    if (label !== 'openread-rtc-v1') return dc
    const trace = { pages: 0, bytes: 0, lookups: [] }
    audit.push(trace)
    const calls = new Map()
    const send = dc.send.bind(dc)
    dc.send = (message) => {
      const request = JSON.parse(message)
      calls.set(request.seq, request)
      return send(message)
    }
    dc.addEventListener('message', ({ data }) => {
      const frame = new DataView(data)
      const seq = frame.getUint32(0)
      const request = calls.get(seq)
      if (request.op === 'catalog') trace.bytes += data.byteLength - 5
      if (!frame.getUint8(4)) return
      calls.delete(seq)
      if (frame.getUint8(4) !== 1) return
      if (request.op === 'catalog') trace.pages++
      if (request.op === 'lookup') {
        const rows = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 5)))
        trace.lookups.push({
          term: request.query,
          ids: rows.map((row) => row.id),
          pages: trace.pages,
        })
      }
    })
    return dc
  }
}
async function term(value) {
  await page.fill('#query', value)
  await page.press('#query', 'Enter')
}
async function total(n) {
  await page.waitForFunction(
    (n) =>
      globalThis.document.querySelector('#total').textContent ===
      n + ' book' + (n === 1 ? '' : 's'),
    n,
    { timeout: 45000 },
  )
}
async function compare(query, expected) {
  const begin = performance.now()
  await term(query)
  await total(expected.length)
  const found = []
  do {
    found.push(
      ...(await page
        .locator('#rows tr[data-id]')
        .evaluateAll((rows) => rows.map((r) => r.dataset.id))),
    )
    if (await page.isDisabled('#nextPage')) break
    assert(found.length < expected.length)
    await page.click('#nextPage')
  } while (found.length < expected.length)
  assert.deepEqual(found.sort(), expected.map((book) => book.id).sort())
  console.log(
    JSON.stringify({ query, hits: found.length, ms: Math.round(performance.now() - begin) }),
  )
}
try {
  console.log({ html: hash(await readFile(html)), host: hash(await readFile(host)), count })
  await generate('a')
  await generate('b')
  browser = await launchChrome()
  console.log('Chrome', browser.version())
  page = await isolatedPage(browser, relay.url, errors)
  await page.context().grantPermissions(['microphone', 'local-network-access'])
  await page.addInitScript(observe)
  await page.goto(html.href)
  await page.waitForSelector('html[data-ready=true]')
  assert.equal(await page.inputValue('#hostAddresses'), '')
  const editions = books.filter((b) => b.i === 0)
  const hot = books.filter((b) => b.i >= 1 && b.i <= 110)
  const unique = books.find((b) => b.side === 'b' && b.i === 1)
  for (const [i, side] of ['a', 'b'].entries()) {
    const query = i === 0 ? 'dat nuoc nguyen' : '0-14-032872-6'
    await term(query)
    await start(side)
    await page.waitForFunction((i) => globalThis.audit[i]?.pages > 0, i, { timeout: 45000 })
    await term('')
    await total(count * (i + 1))
    console.log('joined', side, 'books', count * (i + 1))
  }
  await compare('ĐẤT NƯỚC', editions)
  await compare('nguyen ngoc', editions)
  await compare('ngoc 2022', [editions[1]])
  await compare(isbn, editions)
  await compare('0-14-032872-6', [unique])
  await compare('mua phuong', hot)
  await compare('nguyen 1999', [])
  await term('')
  await stop('b')
  await total(count)
  await compare(
    'mua phuong',
    hot.filter((b) => b.side === 'a'),
  )
  await compare('0-306-40615-2', [editions[0]])
  await unlink(join(root, 'b', editions[1].name))
  await unlink(join(root, 'b', 'b110.txt'))
  await term('dat nuoc 2022')
  await start('b')
  await page.waitForFunction(() => globalThis.audit[2]?.pages > 0, undefined, { timeout: 45000 })
  await term('')
  await total(2 * count - 2)
  await compare(
    'mua phuong',
    hot.filter((b) => b.name !== 'b110.txt'),
  )
  await compare(isbn, [editions[0]])
  await compare('dat nuoc 2022', [])
  await unlink(join(root, 'a', 'a110.txt'))
  await term('')
  await total(2 * count - 3)
  await compare(
    'mua phuong',
    hot.filter((b) => b.i !== 110),
  )
  const traces = await page.evaluate(() => globalThis.audit)
  console.log(JSON.stringify({ traces }))
  assert.deepEqual(errors, [])
  assert.deepEqual(
    traces.map((t) => t.pages),
    [400, 200, 200],
  )
  for (const [i, query, expected] of [
    [0, 'dat nuoc nguyen', [editions[0].id]],
    [1, '9780140328721', [unique.id]],
    [2, 'dat nuoc 2022', []],
  ]) {
    const cold = traces[i].lookups.find((q) => q.term === query)
    assert(cold && cold.pages < count / 50)
    assert.deepEqual(cold.ids, expected)
  }
  console.log('PASS 2 simultaneous catalogs, withdrawal, rejoin, pagination and selective lookups')
} catch (error) {
  if (page && !page.isClosed())
    console.error(
      await page.evaluate(() =>
        JSON.stringify([
          globalThis.audit,
          globalThis.document.querySelector('#total')?.textContent,
          globalThis.document.querySelector('#network')?.textContent,
        ]),
      ),
    )
  throw error
} finally {
  await browser?.close()
  for (const side of children.keys()) await stop(side)
  relay.close()
  await rm(root, { recursive: true, force: true })
}
