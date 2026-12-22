import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readSummaries, resolveManifest, sameContent, providers } from '../apps/web/swarm.js'
import { Catalog } from '../apps/web/catalog.js'
const id = 'a'.repeat(64)
const summary = { name: 'Test.pdf', size: 42, id }
const full = { ...summary, parts: ['b'.repeat(64)] }
const source = (manifest) => ({ books: readSummaries([summary]), manifest })
test('summaries are bounded, unique and cannot smuggle hashes or a destination', () => {
  for (const records of [
    [summary, summary],
    [{ ...summary, name: 'bad.exe' }],
    [{ ...summary, size: 0 }],
    Array(51).fill(summary),
    null,
  ])
    assert.equal(readSummaries(records), null)
  const safe = readSummaries([{ ...full, url: 'https://invalid.example' }]).get(id)
  assert.equal(safe.parts, undefined)
  assert.equal(safe.url, undefined)
  assert.equal(sameContent(safe, full), false)
})
test('manifest lookup retries invalid sources, pins the selected name and respects withdrawal', async () => {
  const { signal } = new AbortController()
  const peers = new Map([
    ['broken', source(async () => ({ ...full, size: 1 }))],
    ['good', source(async () => ({ ...full, name: 'Other.txt' }))],
  ])
  assert.deepEqual(await resolveManifest(summary, peers, signal), full)
  assert.equal(providers(peers, full).size, 2)
  peers.delete('good')
  await assert.rejects(resolveManifest(summary, peers, signal), /unavailable/)
  peers.set(
    'gone',
    source(async () => {
      peers.delete('gone')
      return full
    }),
  )
  await assert.rejects(resolveManifest(summary, peers, signal), /unavailable/)
  await assert.rejects(resolveManifest(summary, peers, AbortSignal.abort()), { name: 'AbortError' })
})
test('changing search retains the active source only within the same revision', () => {
  const catalog = new Catalog()
  const host = { origin: 'https://example.invalid', revision: 'a', ...source(async () => full) }
  catalog.updateSource('a', host)
  catalog.updateSource('a', { ...host, books: new Map() }, id)
  assert(catalog.hasFullSource(id))
  catalog.updateSource('a', { ...host, revision: 'b', books: new Map() }, id)
  assert(!catalog.hasFullSource(id))
})

test('title is bounded metadata and never replaces the pinned filename', async () => {
  const titled = { ...summary, title: 'Vườn cây' }
  const listing = readSummaries([titled]).get(id)
  assert.equal(listing.title, titled.title)
  const manifest = await resolveManifest(
    listing,
    new Map([['peer', source(async () => full)]]),
    new AbortController().signal,
  )
  assert.equal(manifest.name, summary.name)
  assert.equal(manifest.title, titled.title)
  for (const title of ['a'.repeat(161), 'x\u202Efdp', 'foo\nbar', 123, '  '])
    assert.equal(readSummaries([{ ...summary, title }]).get(id).title, undefined)
})

test('host probes stop at a hit, resume after loss and cover late hosts without repeating misses', async () => {
  const { hostSearch } = await import('../apps/web/host-search.js')
  const peers = new Map()
  const add = (n) =>
    peers.set(n, { rtcHost: String(n), search: () => {}, revision: 'a', books: new Map() })
  for (let n = 0; n < 40; n++) add(n)
  const calls = []
  let active = 0,
    peak = 0
  const controller = new AbortController()
  const run = hostSearch(peers, 'test', controller.signal, async (s) => {
    calls.push(s.rtcHost)
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    if (s.rtcHost === '34') {
      s.books = new Map([[id, summary]])
      return 1
    }
    return 0
  })
  await Promise.all([run(), run()])
  assert.equal(peak, 3)
  assert.equal(calls.length, 36)
  add(40)
  await run()
  assert.equal(calls.length, 36)
  peers.delete(34)
  await run()
  assert.equal(calls.length, 41)
  peers.get(40).revision = 'b'
  await run()
  assert.equal(calls.length, 42)
  controller.abort()
  add(41)
  await run()
  assert.equal(calls.length, 42)
})

test('a corrupt advertised source cannot suppress digest recovery from a late search-only host', async () => {
  const { hostSearch } = await import('../apps/web/host-search.js')
  const { bookMeta, makeTransfer, receive } = await import('../apps/web/swarm.js')
  const book = await bookMeta(new File(['good'], 'late.txt'))
  const job = makeTransfer(book, false)
  const peers = new Map([
    [
      'bad',
      { rtcHost: 'bad', books: new Map([[book.id, book]]), request: async () => new Uint8Array(4) },
    ],
  ])
  const calls = []
  const recover = hostSearch(
    peers,
    book.id,
    job.controller.signal,
    async (source) => {
      calls.push(source.rtcHost)
      source.books.set(book.id, book)
      job.wake?.()
      return 1
    },
    true,
  )
  const waiting = Promise.withResolvers()
  const result = receive(job, {
    peers,
    progress: () => {},
    waiting: () => waiting.resolve(recover()),
  })
  await waiting.promise
  assert.ok(job.wake)
  peers.set('new', {
    rtcHost: 'new',
    revision: 'v1',
    search: () => {},
    books: new Map(),
    request: async () => new TextEncoder().encode('good'),
  })
  await recover()
  await result
  assert.deepEqual(calls, ['new'])
  assert.equal(new TextDecoder().decode(job.bytes), 'good')
})

test('RTC summaries prioritize a late match, then fall back through legacy and negative hosts', async () => {
  const { hostSearch, routingBits } = await import('../apps/web/host-search.js')
  const mask = new Uint8Array(1024)
  for (const bit of routingBits('test.pdf')) mask[bit >>> 3] |= 1 << (bit & 7)
  const peers = new Map()
  for (let i = 0; i < 80; i++)
    peers.set(i, {
      rtcHost: String(i),
      books: new Map(),
      revision: 'a',
      search: () => {},
      routing: i === 79 ? mask : i === 42 ? undefined : new Uint8Array(1024),
    })
  for (const [hit, n] of [
    [79, 1],
    [42, 2],
    [78, 80],
    [-1, 80],
  ]) {
    const calls = []
    await hostSearch(peers, 'test', new AbortController().signal, async (s) => {
      calls.push(s.rtcHost)
      return Number(s.rtcHost) === hit ? 1 : 0
    })()
    assert.equal(calls.length, n)
    assert.equal(calls[0], '79')
    if (n > 1) assert.equal(calls[1], '42')
  }
  assert.equal(routingBits('ABC')[0], 2315)
})

test('changing a positive revision cannot starve a waiting legacy source', async () => {
  const { hostSearch } = await import('../apps/web/host-search.js')
  const peers = new Map([
    [
      'A',
      {
        rtcHost: 'A',
        revision: 'a',
        routing: new Uint8Array(1024).fill(255),
        books: new Map(),
        search() {},
      },
    ],
    ['B', { rtcHost: 'B', revision: 'b', books: new Map(), search() {} }],
  ])
  const calls = []
  const run = hostSearch(peers, 'test', new AbortController().signal, async (s) => {
    calls.push(s.rtcHost)
    if (s.rtcHost === 'A' && calls.length < 4) {
      s.revision += 'a'
      run()
      return 0
    }
    s.books = new Map([[id, summary]])
    return 1
  })
  await run()
  assert.deepEqual(calls, ['A', 'B'])
})

test('Search more keeps earlier editions, drains unasked hosts by wave and respects abort', async () => {
  const { hostSearch } = await import('../apps/web/host-search.js')
  const peers = new Map()
  const add = (n) =>
    peers.set(n, {
      rtcHost: String(n),
      books: new Map(),
      revision: 'r1',
      search() {},
    })
  for (let n = 0; n < 11; n++) add(n)
  const calls = []
  const controller = new AbortController()
  const run = hostSearch(peers, 'test', controller.signal, async (s) => {
    calls.push(s.rtcHost)
    const n = Number(s.rtcHost)
    if (![1, 6, 10].includes(n)) return 0
    const book = { ...summary, id: String(n).padStart(64, '0'), name: 'Test edition ' + n + '.pdf' }
    s.books = new Map([[book.id, book]])
    return 1
  })
  await run()
  assert.equal(calls.length, 3)
  assert.ok(run.hasMore())
  await run()
  assert.equal(calls.length, 3)
  await run(true)
  assert.equal(calls.length, 9)
  assert.ok(peers.get(1).books.size && peers.get(6).books.size)
  peers.delete(1)
  await run()
  assert.equal(calls.length, 9)
  await run(true)
  assert.equal(calls.length, 11)
  assert.equal(new Set(calls).size, 11)
  assert.equal(run.hasMore(), false)
  peers.get(2).revision = 'r2'
  assert.ok(run.hasMore())
  await run(true)
  assert.equal(calls.at(-1), '2')
  assert.equal(calls.length, 12)
  controller.abort()
  add(12)
  await run(true)
  assert.equal(calls.length, 12)
  assert.equal(run.hasMore(), false)
})

test('Search more skips departed and synced hosts and discards late hits from a previous revision', async () => {
  const { hostSearch } = await import('../apps/web/host-search.js')
  const peers = new Map()
  for (let i = 0; i < 9; i++)
    peers.set(i, { rtcHost: String(i), books: new Map(), revision: 'a', search() {} })
  peers.get(0).synced = true
  peers.get(0).books.set(id, summary)
  const calls = []
  const run = hostSearch(peers, 'test', new AbortController().signal, async (s) => {
    calls.push(s.rtcHost)
    if (s.rtcHost === '1') {
      peers.delete(4)
      s.revision = 'b'
      return 1
    }
    if (s.rtcHost === '6') {
      s.books = new Map([[id, summary]])
      return 1
    }
    return 0
  })
  await run()
  assert.deepEqual(calls, [])
  await run(true)
  assert.deepEqual(calls, ['1', '2', '3', '5', '6'])
  await run(true)
  assert.deepEqual(calls.slice(5), ['1', '7', '8'])
})

test('dial demand follows live hits, explicit continuation, source loss and cancellation', async () => {
  const { hostSearch } = await import('../apps/web/host-search.js')
  const controller = new AbortController()
  const peers = new Map()
  const pass = hostSearch(peers, 'test', controller.signal, assert.fail)
  assert.equal(pass.needsPeers(), true)
  peers.set('peer:A', source())
  assert.equal(pass.needsPeers(), false)
  pass.advance()
  peers.set('peer:A', source())
  assert.equal(pass.needsPeers(), true)
  const books = new Map()
  peers.set('rtc:B', { books, rtcHost: 'B' })
  assert.equal(pass.needsPeers(), true)
  books.set(id, summary)
  assert.equal(pass.needsPeers(), false)
  peers.delete('rtc:B')
  assert.equal(pass.needsPeers(), true)
  controller.abort()
  assert.equal(pass.needsPeers(), false)
})

test('a digest in a filename cannot stop dialing for the missing file', async () => {
  const { hostSearch } = await import('../apps/web/host-search.js')
  const peers = new Map([['peer:A', { books: new Map([['other', { name: id }]]) }]])
  const pass = hostSearch(peers, id, new AbortController().signal, assert.fail)
  assert.equal(pass.needsPeers(), true)
  peers.set('discovery', source())
  assert.equal(pass.needsPeers(), false)
})

test('an extra edition via the same introduction source satisfies explicit continuation', async () => {
  const { hostSearch } = await import('../apps/web/host-search.js')
  const peers = new Map([['discovery', source()]])
  const pass = hostSearch(peers, 'test', new AbortController().signal, assert.fail)
  pass.advance()
  assert.equal(pass.needsPeers(), true)
  const extra = { ...summary, id: 'c'.repeat(64) }
  peers.get('discovery').books.set(extra.id, extra)
  assert.equal(pass.needsPeers(), false)
})

test('a second matching ID on an existing direct peer stops expansion, repeated catalogs do not', async () => {
  const { hostSearch } = await import('../apps/web/host-search.js')
  const peers = new Map([['peer:A', source()]])
  const pass = hostSearch(peers, 'test', new AbortController().signal, assert.fail)
  pass.advance()
  peers.set('peer:A', source())
  assert.equal(pass.needsPeers(), true)
  const second = { ...summary, id: 'd'.repeat(64) }
  peers.set('peer:A', { books: new Map([[second.id, second]]) })
  assert.equal(pass.needsPeers(), false)
  pass.advance()
  assert.equal(pass.needsPeers(), true)
})
