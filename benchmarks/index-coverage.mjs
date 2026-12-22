// Independent 50-book catalogs. Real signed pages, simulated links and clocks.
// Count UTF-8 JSON requests and replies only, including nulls and continuations.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mock } from 'node:test'
import { createIndexPages } from '../apps/web/index-pages.js'
import { createProviderSigner } from '../apps/web/provider-records.js'
import { createListingStops } from '../apps/web/listing-stops.js'

const count = Number(process.argv[2] ?? 1000)
assert(Number.isSafeInteger(count) && count >= 50 && count % 50 === 0)
const stats = {},
  coverage = {}
let phase
const languages = [
  ['vi', 'Đất nước Vườn', 'dat nuoc vuon nguyen'],
  ['en', 'Blue orchard', 'ORCHARD'],
  ['ja', '青い果樹園', '果樹園'],
  ['fr', 'Jardin étoilé', 'ÉTOILÉ'],
  ['ar', 'بستان أزرق', 'بستان'],
]
const sha = (text) => createHash('sha256').update(text).digest('hex')
const copy = (x) => JSON.parse(JSON.stringify(x))
const bytes = (x) => Buffer.byteLength(JSON.stringify(x))

function peer(label, rights = {}) {
  const id = label.padStart(20, '0')
  const signer = createProviderSigner(id),
    stops = createListingStops()
  const books = new Map(),
    proofs = new Map(),
    direct = new Map()
  const actions = {}
  const session = {
    makeAction(name) {
      return (actions[name] = {
        onReceive(fn) {
          this.allow = fn
        },
        onRequest(fn) {
          this.answer = fn
        },
        async request(req, { target, signal }) {
          signal.throwIfAborted()
          const remote = direct.get(target).actions[name]
          const sent = bytes(req)
          const row = (stats[phase] ??= {
            calls: 0,
            sent: 0,
            received: 0,
            rows: 0,
            nulls: 0,
            maxReply: 0,
          })
          row.calls++
          row.sent += sent
          if (!remote.allow({ kind: 'request', peerId: id, byteLength: sent }))
            throw Error('request denied')
          const result = copy(await remote.answer(copy(req), { peerId: id }))
          const received = bytes(result)
          row.received += received
          row.maxReply = Math.max(row.maxReply, received)
          if (result) row.rows += result[6].length
          else row.nulls++
          if (!this.allow({ kind: 'response', peerId: target, byteLength: received }))
            throw Error('reply denied')
          return result
        },
      })
    },
  }
  const pages = createIndexPages({
    session,
    direct,
    self: () => id,
    settings: () => rights,
    permits: stops.permits,
    snapshot: () => ({ books: [...books.values()] }),
    proof: (key) => proofs.get(key),
    signPage: signer.signPage,
  })
  return { id, signer, actions, books, proofs, stops, pages, rights, direct }
}

function link(a, b, connected) {
  for (const [x, y] of [
    [a, b],
    [b, a],
  ]) {
    if (connected)
      x.direct.set(y.id, {
        indexPages: 1,
        pageSource: !!y.rights.publish,
        pageServe: !!y.rights.serve,
        pageCache: !!y.rights.cache,
        providerKey: y.signer.key,
        books: y.books,
        actions: y.actions,
      })
    else x.direct.delete(y.id)
    x.pages.changed()
  }
}

async function tick(ms = 350) {
  mock.timers.tick(ms)
  await new Promise((resolve) => setImmediate(resolve))
}

async function sync(name, from, to, refresh) {
  link(from, to, true)
  for (phase of refresh ? [name, refresh] : [name]) {
    const before = stats[phase]?.calls ?? 0
    await tick(phase === refresh ? 3500 : 350)
    for (let i = 1; i < 10; i++) await tick()
    assert.equal(stats[phase].calls - before, 10)
    assert.equal(stats[phase].nulls, 0)
  }
  link(from, to, false)
}

async function run(group) {
  const source = peer('source' + group, { publish: true })
  const mirror = peer('mirror' + group, { cache: true, serve: true })
  const next = peer('next' + group, { cache: true })
  const reader = peer('reader' + group)
  const queries = []
  for (let i = 0; i < 50; i++) {
    const tag = 'volume' + String(group * 50 + i).padStart(8, '0')
    const [language, title, term] = languages[i % languages.length]
    const id = sha(tag)
    const edition = { language, author: 'Nguyễn An', ...(i === 0 ? { isbn: '9780306406157' } : {}) }
    source.books.set(id, { id, name: tag + '.txt', size: tag.length, title, edition })
    source.proofs.set(id, source.signer.sign(id, true))
    queries.push([language, term + ' ' + tag, id])
  }
  const sorted = [...source.books.keys()].sort()
  const [first] = sorted,
    last = sorted.at(-1)
  await sync('publish', source, mirror)
  await sync('handoff', mirror, next)
  assert.equal((await next.pages.lookup(first))[0].key, source.signer.key)

  // One revision while split. The mirror moves the edited page to the end.
  source.books.get(first).title += ' Phục hồi'
  source.proofs.set(first, source.signer.sign(first, true))
  assert.deepEqual(await next.pages.lookup('phuc hoi'), [])
  await sync('delta', source, mirror)
  await sync('rejoin', mirror, next, 'steady')
  assert.equal((await next.pages.lookup('phuc hoi'))[0].digest, first)

  next.rights.serve = true
  link(next, reader, true)
  const isbn = queries[0][2]
  queries.push(
    ['nfd', 'VƯỜN'.normalize('NFD') + ' ' + source.books.get(isbn).name, isbn],
    ['isbn10', '0-306-40615-2', isbn],
    ['isbn13', '9780306406157', isbn],
    ['digest', last, last],
  )
  phase = 'selective'
  for (const [language, query, id] of queries) {
    await tick()
    const hints = await reader.pages.lookup(query)
    const row = (coverage[language] ??= { hits: 0, misses: 0 })
    if (hints.length) {
      assert.equal(hints.length, 1)
      assert.equal(hints[0].digest, id)
      assert.equal(hints[0].key, source.signer.key)
      row.hits++
    } else row.misses++
  }
  phase = 'common'
  await tick()
  const common = await reader.pages.lookup('nguyen an')
  assert.equal(new Set(common.map((h) => h.digest)).size, 6)
  assert(common.every((h) => source.books.has(h.digest)))
  phase = 'absent'
  await tick()
  assert.deepEqual(await reader.pages.lookup('nonexistent'), [])
  link(next, reader, false)
  next.rights.serve = false

  // An isolated custodian can still have a hint until the signed stop arrives.
  const stop = source.signer.stop(source.proofs.get(last))
  source.books.delete(last)
  assert.equal((await next.pages.lookup(last)).length, 1)
  for (const holder of [mirror, next]) {
    assert(holder.stops.notice(copy(stop)))
    holder.pages.changed()
    assert.deepEqual(await holder.pages.lookup(last), [])
  }
  await sync('withdraw', source, mirror)
  await sync('repair', mirror, next)
  for (const id of sorted) assert.equal((await next.pages.lookup(id)).length, Number(id !== last))
  next.rights.cache = false
  next.pages.changed()
  assert.deepEqual(await next.pages.lookup(first), [])
  for (const p of [source, mirror, next, reader]) {
    p.pages.close()
    p.signer.close()
  }
}

mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 2000000000000 })
mock.method(performance, 'now', () => Date.now())
const groups = count / 50
for (let i = 0; i < groups; i++) await run(i)
assert.equal(stats.delta.rows, groups)
assert.equal(
  stats.selective.rows,
  Object.values(coverage).reduce((n, r) => n + r.hits, 0),
)
assert.equal(stats.common.calls, 2 * groups)
assert.equal(stats.absent.nulls, groups)
for (const row of Object.values(stats)) assert(row.maxReply <= 14 * 1024)
console.log(
  JSON.stringify(
    {
      simulation: true,
      books: count,
      groups,
      coverage,
      common: { hits: 6 * groups, possible: count },
      absent: groups,
      staleBeforeStop: groups,
      withdrawn: groups,
      repaired: 49 * groups,
      stats,
      bytes: Object.values(stats).reduce((n, r) => n + r.sent + r.received, 0),
    },
    null,
    2,
  ),
)
assert(Object.values(coverage).every((r) => !r.misses))
