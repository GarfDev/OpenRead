// Run the same file in each export. No sockets or wall-clock throughput assumptions.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Catalog } from '../apps/web/catalog.js'
import { createReplicas } from '../apps/web/replicas.js'
import { bookMeta, sha, summary } from '../apps/web/swarm.js'

const unit = 8192
const windowBytes = 16 * unit
const owner = new Catalog()
const all = []
for (const size of [16, 12, 8, 6, 4, 3, 2, 1, 1, 1, 1]) {
  const file = new File(
    [String.fromCharCode(65 + all.length).repeat(unit * size)],
    all.length + '.txt',
  )
  const book = await bookMeta(file)
  owner.addVerified(book, file, { share: true })
  all.push(book)
}
const rare = all.slice(0, 8)
const [common, missing, personal] = all.slice(8)
const origin = { books: owner.books, request: (id, index) => owner.readPiece({ id, index }) }
const map = (items) => new Map(items.map((item) => [item.id, item]))
async function settle(r) {
  const deadline = performance.now() + 5000
  while ([...r.entries.values()].some((e) => e.state === 'copying')) {
    assert(performance.now() < deadline)
    await setImmediate()
  }
}

// This survivor actually obtained its own approved, verified RAM copies.
const source = new Catalog()
source.updateSource('peer:origin', origin)
const survivor = createReplicas({ library: source, busy: () => false, changed() {} })
for (const book of [...rare, common]) assert(survivor.approve(book))
await settle(survivor)
source.updateSource('peer:origin', null)
survivor.reconcile()
assert.equal(survivor.books().length, rare.length + 1)
const verified = map(survivor.books())

async function trial(order) {
  const library = new Catalog()
  let busy = true,
    bytes = 0,
    manifests = 0,
    early = 0
  const reads = []
  const r = createReplicas({
    library,
    busy: () => busy,
    changed() {
      const ready = r.books()
      assert(!ready.some((b) => b.id === personal.id))
      if (bytes <= windowBytes) early = ready.length
    },
  })
  const capacity = all.reduce((n, b) => n + b.size, 0)
  r.setCapacity(capacity)
  // Identical synthetic advertisements. All six routes leave before repair.
  for (let i = 0; i < 6; i++) library.updateSource('peer:' + i, origin)
  for (const book of [common, ...order, missing, personal]) assert(r.approve(book))
  assert.equal(r.used(), capacity)
  library.addVerified(personal, owner.local.get(personal.id))
  for (let i = 0; i < 6; i++) library.updateSource('peer:' + i, null)
  r.reconcile()
  assert.equal(r.used(), capacity - personal.size)
  assert.equal(r.entries.has(personal.id), false)
  mock.timers.tick(60000)
  assert.equal(r.books().length, 0)

  const read = (key) => async (id, index) => {
    assert(!busy)
    const data = await survivor.readPiece({ id, index })
    bytes += data.length
    reads.push([id, key])
    return data
  }
  library.updateSource('peer:survivor', {
    books: map(survivor.books().map(summary)),
    manifest: async (id) => {
      manifests++
      return verified.get(id)
    },
    request: read('compact'),
  })
  // A second route to the common file does not prove a second operator.
  library.updateSource('peer:other', { books: map([common]), request: read('full') })
  r.reconcile()
  mock.timers.tick(5001)
  assert.equal(manifests + bytes, 0)
  busy = false
  r.reconcile()
  await settle(r)
  assert.equal(reads.at(-1)[0], common.id)
  assert.equal(reads.length, verified.size)
  assert.equal(r.books().length, verified.size)
  assert.equal(r.copies(missing), 0)
  await assert.rejects(r.readPiece({ id: missing.id, index: 0 }))
  library.updateSource('peer:survivor', null)
  library.updateSource('peer:other', null)
  r.reconcile()
  mock.timers.tick(60000)
  assert.equal(r.books().length, verified.size)
  await assert.rejects(r.readPiece({ id: missing.id, index: 0 }))
  for (const { id } of verified.values()) {
    assert.equal(await sha(await r.readPiece({ id, index: 0 })), id)
  }

  // Rejoin supplies the previously unavailable listing. Retain all verified copies.
  library.updateSource('peer:0', { ...origin, books: map([missing, personal]) })
  r.reconcile()
  mock.timers.tick(2001)
  await settle(r)
  assert.equal(await sha(await r.readPiece({ id: missing.id, index: 0 })), missing.id)
  assert.equal(r.books().length, verified.size + 1)
  r.clear()
  assert.equal(r.used(), 0)
  assert.equal(await sha(await library.local.get(personal.id).arrayBuffer()), personal.id)
  assert.equal(library.seeds.size, 0)
  await assert.rejects(library.readPiece({ id: personal.id, index: 0 }))
  return {
    order: order.map((b) => b.size / unit),
    early,
    bytes,
    manifests,
    commonRoute: reads.at(-1)[1],
  }
}

mock.timers.enable({ apis: ['Date', 'setTimeout'] })
mock.method(Math, 'random', () => 0.5)
const trials = []
try {
  for (const list of [rare, rare.toReversed()]) {
    for (let i = 0; i < list.length; i++)
      trials.push(await trial([...list.slice(i), ...list.slice(0, i)]))
  }
} finally {
  mock.reset()
}
console.log(JSON.stringify({ windowBytes, trials }, null, 2))
