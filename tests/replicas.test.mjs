import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { Catalog } from '../src/catalog.js'
import { createReplicas } from '../src/replicas.js'
import { bookMeta, CHUNK, MAX_BOOKS, summary } from '../src/swarm.js'

const bytes = new TextEncoder().encode('a'.repeat(CHUNK + 7))
const book = await bookMeta(new File([bytes], 'orchard.txt'))
const second = await bookMeta(new File(['a'], 'other.txt'))
const state = (r, b = book) => r.entries.get(b.id)?.state
const until = (t, fn) => t.waitFor(() => assert.ok(fn()), { interval: 1, timeout: 2000 })
function setup() {
  const library = new Catalog()
  const env = { library, busy: false, published: [], reads: [] }
  const r = createReplicas({
    library,
    busy: () => env.busy,
    changed: () => env.published.push(r.books().map((b) => b.id)),
  })
  function add(key = 'peer:a', item = book, overrides = {}) {
    library.updateSource(key, {
      books: new Map([[item.id, item]]),
      manifest: async () => book,
      async request(id, index) {
        env.reads.push([key, id, index])
        return id === second.id
          ? Uint8Array.of(97)
          : bytes.slice(index * CHUNK, (index + 1) * CHUNK)
      },
      ...overrides,
    })
    r.reconcile()
  }
  return Object.assign(env, { r, add })
}

test('only a pinned, visible direct listing can be approved, never a private file or an indirect hint', () => {
  const { library, r, add, reads } = setup()
  for (const key of ['rtc:a', 'host:b', 'discovery']) add(key)
  library.updateSource('peer:partial', { books: new Map(), partial: { book, have: '11' } })
  assert.equal(r.copies(book), 0)
  assert.equal(r.approve(book), false)
  add()
  assert.equal(r.entries.size, 0)
  assert.deepEqual(reads, [])
  for (const change of [{ name: 'other.txt' }, { size: 1 }, { id: second.id }])
    assert.equal(r.approve({ ...book, ...change }), false)
  library.addVerified(book, new Blob([bytes]))
  assert.equal(r.approve(book), false)
  assert.equal(r.copies(book), 1)
  library.setSharing(book.id, true)
  assert.equal(r.copies(book), 2)
})

test('a compact source becomes a verified RAM seed with isolated pieces until withdrawal', async (t) => {
  const { r, add, library, published, reads } = setup()
  add('peer:a', summary(book))
  assert.equal(r.approve(summary(book)), true)
  assert.equal(r.approve(book), false)
  assert.equal(state(r), 'copying')
  assert.deepEqual(r.books(), [])
  await assert.rejects(r.readPiece({ id: book.id, index: 0 }))
  await until(t, () => state(r) === 'ready')
  assert.deepEqual(r.books()[0].parts, book.parts)
  assert.equal(r.copies(book), 2)
  assert.equal(library.local.size + library.seeds.size, 0)
  assert.equal(reads.length, 2)
  assert.ok(published.some((ids) => ids.includes(book.id)))
  const piece = () => r.readPiece({ id: book.id, index: 1 })
  const chunk = await piece()
  assert.deepEqual(chunk, bytes.slice(CHUNK))
  chunk[0] = 0
  assert.deepEqual(await piece(), bytes.slice(CHUNK))
  for (const index of [-1, 0.5, 2, '0']) await assert.rejects(r.readPiece({ id: book.id, index }))
  library.updateSource('peer:a', null)
  r.reconcile()
  assert.equal(r.copies(book), 1)
  assert.deepEqual(await piece(), bytes.slice(CHUNK))
  r.revoke(book.id)
  assert.deepEqual(published.at(-1), [])
  await assert.rejects(piece())
})

test('three includes the origin, partial and unrelated copies do not count', async (t) => {
  const { r, add, library } = setup()
  add()
  add('peer:b', summary(book))
  add('peer:c')
  add('peer:d', { ...book, name: 'renamed.txt' })
  assert.equal(r.copies(book), 3)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  assert.ok(r.approve(book))
  assert.equal(state(r), 'standby')
  library.updateSource('peer:c', null)
  r.reconcile()
  t.mock.timers.tick(2500)
  assert.equal(state(r), 'standby')
  add('peer:c')
  t.mock.timers.tick(6000)
  assert.equal(state(r), 'standby')
  library.updateSource('peer:c', null)
  r.reconcile()
  t.mock.timers.tick(5001)
  t.mock.timers.reset()
  await until(t, () => state(r) === 'ready')
  assert.equal(r.copies(book), 3)
})

test('64 MiB and 50 advertised seeds include waiting reservations and personal seeds take priority', () => {
  const e = setup()
  e.busy = true
  const large = { ...summary(book), size: 64 * 1024 * 1024 }
  e.add('peer:a', large)
  e.add('peer:b', second)
  assert.ok(e.r.approve(large))
  assert.equal(e.r.approve(second), false)
  assert.equal(state(e.r), 'waiting')
  e.r.revoke(large.id)
  for (let i = 0; i < MAX_BOOKS - 1; i++) e.library.seeds.add(String(i))
  assert.ok(e.r.approve(second))
  assert.equal(e.r.approve(large), false)
  e.library.seeds.add('last')
  e.r.reconcile()
  assert.equal(e.r.entries.size, 0)
  assert.equal(e.r.approve(second), false)
  assert.deepEqual(e.reads, [])
})

test('an invalid manifest, bad piece, wrong digest or unsafe bytes cannot be published or auto-retried', async (t) => {
  for (const mode of ['manifest', 'piece', 'digest', 'screen', 'transport']) {
    const { r, add, published, reads } = setup()
    const listing =
      mode === 'digest'
        ? { ...book, id: '0'.repeat(64) }
        : mode === 'screen'
          ? { ...book, name: 'fake.pdf' }
          : book
    const overrides = {}
    if (mode === 'manifest') overrides.manifest = async () => ({ ...book, name: 'different.txt' })
    if (mode === 'piece') overrides.request = async () => new Uint8Array(CHUNK)
    if (mode === 'transport')
      overrides.request = async () => {
        throw Error('disconnected')
      }
    add('peer:a', mode === 'manifest' ? summary(book) : listing, overrides)
    assert.ok(r.approve(listing))
    await until(t, () => state(r, listing) === 'failed')
    const before = reads.length
    r.reconcile()
    await setImmediate()
    assert.equal(reads.length, before)
    assert.equal(state(r, listing), 'failed')
    assert.ok(published.every((ids) => !ids.length))
    await assert.rejects(r.readPiece({ id: listing.id, index: 0 }))
  }
})

test('a foreground job aborts the copy, and approved files resume one at a time', async (t) => {
  const e = setup()
  const pending = Promise.withResolvers()
  let signal
  e.add('peer:a', summary(book), {
    manifest: (_, abort) => {
      signal = abort
      return pending.promise
    },
  })
  e.add('peer:b', second)
  assert.ok(e.r.approve(book))
  assert.ok(e.r.approve(second))
  assert.equal(state(e.r, second), 'waiting')
  e.busy = true
  e.r.reconcile()
  assert.ok(signal.aborted)
  pending.resolve(book)
  await setImmediate()
  assert.equal(state(e.r), 'waiting')
  assert.deepEqual(e.reads, [])
  e.busy = false
  e.r.reconcile()
  await until(t, () => e.r.books().length === 2)
  assert.equal(e.reads.at(-1)[1], second.id)
  e.r.clear()
  assert.deepEqual(e.r.books(), [])
  assert.equal(e.r.entries.size, 0)
})

test('no late publication after revocation, clearing, source change, reaching target, local adoption or a quota race', async (t) => {
  for (const mode of ['revoke', 'clear', 'withdraw', 'rename', 'target', 'local', 'slot']) {
    const { library, r, add, published } = setup()
    const gate = Promise.withResolvers()
    let pending
    add('peer:a', book, {
      async request(_, index, signal) {
        pending = signal
        await gate.promise
        return bytes.slice(index * CHUNK, (index + 1) * CHUNK)
      },
    })
    assert.ok(r.approve(book))
    await until(t, () => pending !== undefined)
    if (mode === 'revoke') r.revoke(book.id)
    if (mode === 'clear') r.clear()
    if (mode === 'withdraw') library.updateSource('peer:a', null)
    if (mode === 'rename') add('peer:a', { ...book, name: 'new.txt' })
    if (mode === 'target') {
      add('peer:b')
      add('peer:c')
    }
    if (mode === 'local') library.addVerified(book, new Blob([bytes]))
    if (mode === 'slot') for (let i = 0; i < MAX_BOOKS; i++) library.seeds.add(String(i))
    r.reconcile()
    assert.ok(pending.aborted, mode)
    gate.resolve()
    await until(t, () => state(r) !== 'copying')
    assert.ok(
      published.every((ids) => !ids.length),
      mode,
    )
    assert.deepEqual(r.books(), [])
    await assert.rejects(r.readPiece({ id: book.id, index: 0 }))
  }
})

test('reapproving the same digest cannot publish the canceled manifest under the new consent', async (t) => {
  const { r, add, published, reads } = setup()
  const old = Promise.withResolvers(),
    replacement = Promise.withResolvers()
  add('peer:a', summary(book), { manifest: () => old.promise })
  assert.ok(r.approve(book))
  r.revoke(book.id)
  add('peer:a', summary(book), { manifest: () => replacement.promise })
  assert.ok(r.approve(book))
  old.resolve(book)
  await until(t, () => state(r) === 'copying')
  assert.deepEqual(reads, [])
  assert.ok(published.every((ids) => !ids.length))
  replacement.resolve(book)
  await until(t, () => state(r) === 'ready')
  assert.equal(reads.length, 2)
  assert.equal(published.filter((ids) => ids.length).length, 1)
})

test('withdrawal cancels a pending repair and a failed source alone cannot trigger a retry', async (t) => {
  const { r, add, library, reads } = setup()
  add('peer:a', book, {
    request: async () => {
      throw Error('gone')
    },
  })
  assert.ok(r.approve(book))
  await until(t, () => state(r) === 'failed')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  r.reconcile()
  t.mock.timers.tick(90000)
  assert.equal(state(r), 'failed')
  add('peer:b')
  assert.ok(r.entries.get(book.id).timer)
  library.updateSource('peer:b', null)
  r.reconcile()
  t.mock.timers.tick(90000)
  assert.equal(state(r), 'failed')
  assert.equal(r.entries.get(book.id).timer, null)
  add('peer:c')
  assert.ok(r.entries.get(book.id).timer)
  r.revoke(book.id)
  t.mock.timers.tick(90000)
  assert.equal(r.entries.size, 0)
  assert.equal(reads.length, 0)
})
