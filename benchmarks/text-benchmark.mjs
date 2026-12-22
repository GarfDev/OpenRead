// Node 24, offline: node benchmarks/text-benchmark.mjs 100000
// For comparison copy this script into a v0.25.0 archive and add --legacy.
// Materialize the roster and one reader's two-hop slice, not N running tabs.
// Real indexes and discovery endpoints, synthetic transport, no external I/O.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createDiscovery } from '../apps/web/discovery.js'
import { isbn13 } from '../apps/web/editions.js'
import {
  assignments,
  buildIndex,
  findNearby,
  fullMask,
  ROUTING_BYTES,
} from '../apps/web/peer-index.js'
import { neighborIds } from '../apps/web/neighbors.js'

const n = Number(process.argv[2] ?? 1000)
assert(Number.isSafeInteger(n) && n >= 100)
const legacy = process.argv.includes('--legacy')
const pacing = await import('../apps/web/neighbors.js')
const adaptive = !legacy && !!pacing.demandGap
const firstCatalogWaitMs =
  adaptive && !process.argv.includes('--plain-schedule') ? (pacing.firstCatalogWait ?? 0) : 0
const text = legacy ? null : await import('../apps/web/text-index.js')
const cpu = process.cpuUsage()
const wall = () => Number(process.hrtime.bigint()) / 1e6
const started = wall()
let clock = 0
Object.defineProperty(performance, 'now', { value: () => clock })
assert.equal(isbn13('0-306-40615-2'), '9780306406157')
const digest = (s) => createHash('sha256').update(String(s)).digest('hex')
const ids = Array.from({ length: n }, (_, i) => String(i).padStart(20, '0'))
const reader = ids[0]
const order = [...neighborIds(reader, ids)].sort((a, b) => digest(a).localeCompare(digest(b)))
// A common sorted ring is translation invariant. Include remote sources only.
const adjacent = (id) => order.map((step) => ids[(Number(id) + Number(step)) % n])
const sources = new Map()
const books = []
const token = (i) => String(i).padStart(6, '0')
function listing(i) {
  return {
    id: digest(i),
    name: 'scan' + token(i) + '.pdf',
    size: 100 + i,
    title: 'Đất nước Vườn' + token(i),
    edition: {
      author: 'Nguyễn Ngọc',
      publisher: 'Văn Học',
      language: 'vi',
      year: 2020 + (i % 4),
      ...(i === 0 ? { isbn: '9780306406157' } : {}),
    },
  }
}
for (const v of order)
  for (const id of adjacent(v)) {
    if (id === reader || order.includes(id) || sources.has(id)) continue
    const book = listing(books.length)
    books.push(book)
    sources.set(id, { masks: assignments(adjacent(id)), books: new Map([[book.id, book]]) })
  }
// One provider has multiple editions, beyond the first response's 20 rows.
const editions = sources.values().next().value.books
for (let i = 0; i < 31; i++) {
  const book = { ...listing(books.length), title: 'Đất nước Mùa gió' }
  books.push(book)
  editions.set(book.id, book)
}
// Independent exhaustive reference for this Vietnamese fixture.
const fold = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd')
const corpus = books.map((b) => [
  b.id,
  fold([b.name, b.title, ...Object.values(b.edition)].join('\n')),
])
function reference(q) {
  const terms = fold(q).split(/\s+/)
  return new Set(corpus.filter(([, s]) => terms.every((t) => s.includes(t))).map(([id]) => id))
}
function session(send, handlers = {}) {
  return {
    makeAction(name) {
      return {
        onReceive() {},
        onRequest(fn) {
          handlers[name] = fn
        },
        request(payload, { target }) {
          return send(name, payload, target)
        },
      }
    },
  }
}
function endpoint(id, missing = false) {
  const direct = new Map([[reader, { request() {}, books: new Map() }]])
  for (const key of adjacent(id)) {
    const p = sources.get(key)
    if (!p) continue
    const shards = p.masks.get(id)
    direct.set(key, {
      books: p.books,
      volunteer: true,
      shards,
      textShards: missing ? '0'.repeat(64) : shards,
    })
  }
  const old = buildIndex(direct)
  const index = text?.buildTextIndex(direct)
  const handlers = {}
  createDiscovery({
    direct,
    session: session(null, handlers),
    volunteering: () => true,
    lookup(q, exclude, limit) {
      const hits = old.find(q, exclude, limit)
      return hits.length ? hits : findNearby(direct, q, exclude, limit)
    },
    textPage: index?.page,
  })
  return {
    handlers,
    peer: {
      volunteer: true,
      indexed: true,
      books: new Map(),
      coverage: old.coverage,
      textVersion: !!index,
      textCoverage: index?.coverage,
    },
  }
}
const buildStart = wall()
const servers = new Map(order.map((id) => [id, endpoint(id)]))
const buildMs = wall() - buildStart
const bytes = (value) => Buffer.byteLength(JSON.stringify(value))
async function run(input, mode = 'warm') {
  const query = isbn13(input) || input.toLowerCase()
  const expected = reference(query)
  let restoredMs,
    largestReply = 0
  const direct = new Map(),
    recipients = new Set(),
    terms = new Set()
  let found = new Map(),
    requests = 0,
    sent = 0,
    received = 0,
    more = 0,
    peak = 0,
    pending = 0
  const signal = new AbortController().signal
  const sessionMock = session(async (name, data, target) => {
    const start = clock
    terms.add(data.term ?? data.query)
    recipients.add(target)
    requests++
    peak = Math.max(peak, ++pending)
    const outgoing = bytes(data)
    assert(outgoing <= 1536)
    sent += outgoing
    const result = await servers.get(target).handlers[name](data, { peerId: reader })
    const incoming = bytes(result)
    assert(incoming <= 32 * 1024)
    largestReply = Math.max(largestReply, incoming)
    received += incoming
    pending--
    clock = Math.max(clock, start + 20)
    return result
  })
  const client = createDiscovery({
    direct,
    session: sessionMock,
    onSource(_, source) {
      found = source?.books ?? new Map()
    },
  })
  const add = (id) => {
    const peer = { ...servers.get(id).peer }
    if (mode === 'saturated' || mode === 'stale') {
      const hasTarget = adjacent(id).some((k) => sources.get(k)?.books.has(books[0].id))
      const mask = new Uint8Array(ROUTING_BYTES).fill(mode === 'stale' && hasTarget ? 0 : 255)
      if (legacy) peer.coverage = mask
      else peer.textCoverage = mask
    }
    direct.set(id, peer)
  }
  clock += 350
  const start = clock,
    begin = wall()
  if (mode === 'cold') {
    // Known roster, no inbound offers. Each successful setup takes 20 ms.
    const initial = adaptive ? pacing.demandStart : 850
    const gap = adaptive ? pacing.demandGap(0, true) : 320
    const extra = Math.max(0, 20 + firstCatalogWaitMs - gap)
    for (const [i, id] of order.entries()) {
      clock = Math.max(clock, start + initial + 20 + i * gap + (i ? extra : 0))
      add(id)
      await client.search(query, signal, i ? 'resume' : 'new')
      if (found.size) break
    }
  } else {
    for (const id of order) add(id)
    await client.search(query, signal)
  }
  const first = {
    ms: clock - start,
    wallMs: wall() - begin,
    hits: found.size,
    requests,
    bytes: sent + received,
    peers: recipients.size,
  }
  let usableMs = first.hits ? first.ms : null
  if (mode === 'churn') {
    assert(found.size)
    const holders = [...direct.keys()].filter((id) =>
      adjacent(id).some((key) => sources.get(key)?.books.has(books[0].id)),
    )
    for (const id of holders) {
      direct.delete(id)
      client.withdraw(id)
    }
    assert.equal(found.size, 0)
    clock += 1500
    const back = clock
    for (const id of holders) {
      const fresh = 'r' + id.slice(1)
      const replacement = endpoint(id)
      servers.set(fresh, replacement)
      add(fresh)
    }
    await client.search(query, signal, 'resume')
    restoredMs = clock - back
    assert(found.size)
  }
  while (client.hasMore()) {
    assert(++more <= books.length + order.length, 'non-progressing cursor')
    clock += 350
    await client.search(query, signal, 'more')
    if (found.size && usableMs === null) usableMs = clock - start
  }
  if (mode === 'cold' && !found.size) assert.equal(direct.size, order.length)
  for (const id of found.keys()) assert(expected.has(id), 'false positive')
  if (!legacy) assert.equal(found.size, expected.size, input)
  const row = {
    input,
    mode,
    expected: expected.size,
    usableMs,
    first,
    hits: found.size,
    more,
    requests,
    peak,
    recipients: recipients.size,
    sent,
    received,
    largestReply,
    restoredMs,
    terms: [...terms],
    ms: clock - start,
  }
  client.close()
  return row
}
const percentile = (xs, p) => xs.slice().sort((a, b) => a - b)[Math.ceil(xs.length * p) - 1]
const dist = (xs) => ({ p50: percentile(xs, 0.5), p95: percentile(xs, 0.95) })
async function suite(queries, mode) {
  const rows = []
  for (const q of queries) rows.push(await run(q, mode))
  const sum = (f) => rows.reduce((s, r) => s + f(r), 0)
  return {
    mode,
    n: rows.length,
    expected: sum((r) => r.expected),
    found: sum((r) => r.hits),
    firstHits: sum((r) => r.first.hits),
    firstMs: dist(rows.map((r) => r.first.ms)),
    wallMs: dist(rows.map((r) => r.first.wallMs)),
    peers: dist(rows.map((r) => r.first.peers)),
    bytes: dist(rows.map((r) => r.first.bytes)),
    exhaustiveBytes: dist(rows.map((r) => r.sent + r.received)),
    continuations: dist(rows.map((r) => r.more)),
    usableMs: rows.some((r) => r.usableMs !== null)
      ? dist(rows.filter((r) => r.usableMs !== null).map((r) => r.usableMs))
      : null,
    firstOver2s: sum((r) => Number(r.first.ms > 2000)),
    over2s: sum((r) => Number(r.usableMs > 2000)),
    lateExample: rows.find((r) => !r.first.hits && r.hits),
    sample: rows[0],
  }
}
const ordinary = Array.from({ length: 48 }, (_, i) => {
  const x = token(Math.floor((i * sources.size) / 48))
  return ['đất vuon' + x, 'scan' + x + '.pdf', 'NGUYỄN Vườn' + x, ('Vườn' + x).normalize('NFD')][
    i % 4
  ]
})
const misses = Array.from({ length: 20 }, (_, i) => 'zzmissing' + token(i))
const suites = []
for (const mode of ['warm', 'cold', 'saturated']) suites.push(await suite(ordinary, mode))
for (const mode of ['warm', 'cold']) suites.push(await suite(misses, mode))
// A common author shared by all books can look selective if one of its
// counters has few owners near this reader. Keep this stress set separate.
const commonAuthor = await suite(
  Array.from({ length: 16 }, (_, i) => 'Ngọc vuon' + token(Math.floor((i * sources.size) / 16))),
  'warm',
)
const cases = []
for (const q of [
  'Đất nước',
  'Mùa gió',
  'mua van hoc 2021',
  '0-306-40615-2',
  'Nguyễn 2037',
  'Ngọc vuon000000',
])
  cases.push(await run(q))
cases.push(await run('scan000000.pdf', 'stale'), await run('scan000000.pdf', 'churn'))
function usage() {
  const { user, system } = process.cpuUsage(cpu)
  return {
    wallMs: wall() - started,
    cpuMs: (user + system) / 1000,
    peakRSSMiB: process.resourceUsage().maxRSS / 1024,
  }
}
const workload = usage()
let stress
if (text) {
  const distribution = Array(64).fill(0)
  for (const b of books) distribution[text.textSlot('dat', b.id)]++
  const owners = assignments(order)
  const loads = [...owners.values()].map((m) =>
    distribution.reduce((s, c, i) => s + (m[i] === '1' ? c : 0), 0),
  )
  assert.equal(
    loads.reduce((a, b) => a + b),
    2 * books.length,
  )
  for (const id of order) servers.set(id, endpoint(id, true))
  cases.push(await run(ordinary[0], 'missing'))
  // Force posting exhaustion in a separate local stress fixture. No provider
  // sends more than 50 listings. Tail lookup must still reach the scan.
  const direct = new Map()
  for (let i = 0; i < 200; i++) {
    const rows = new Map()
    for (let j = 0; j < 50; j++) {
      const b = listing(i * 50 + j)
      if (i === 199 && j === 49) b.title = 'zztailexhausted'
      rows.set(b.id, b)
    }
    direct.set(String(i), { volunteer: true, books: rows, textShards: fullMask })
  }
  const t = wall()
  const index = text.buildTextIndex(direct)
  const build = wall() - t
  const scan = wall()
  const tail = index.page('zztailexhausted', reader)
  assert.equal(tail.items[0].id, digest(9999))
  const tailMs = wall() - scan
  assert.equal(index.page('scan000000', reader).items.length, 1)
  direct.get('0').volunteer = false
  const withdrawn = index.page('scan000000', reader)
  assert.equal(withdrawn.items.length, 0)
  stress = {
    hotSlots: distribution.filter(Boolean).length,
    maxStripe: Math.max(...distribution),
    ownerMin: Math.min(...loads),
    ownerMax: Math.max(...loads),
    owners: loads.filter(Boolean).length,
    saturatedCounters: index.coverage.filter((x) => x === 255).length,
    buildMs: build,
    tailMs,
    withdrawnHits: withdrawn.items.length,
    after: tail.after,
  }
}
console.log(
  JSON.stringify({
    n,
    legacy,
    adaptive,
    firstCatalogWaitMs,
    neighbors: order.length,
    providers: sources.size,
    books: books.length,
    coverageBytes: order.length * ROUTING_BYTES * (legacy ? 1 : 2),
    buildMs,
    suites,
    commonAuthor,
    cases,
    stress,
    workload,
    total: usage(),
  }),
)
