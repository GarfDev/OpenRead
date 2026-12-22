import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { Catalog } from '../apps/web/catalog.js'
import { createReplicas } from '../apps/web/replicas.js'
import { bookMeta, CHUNK, MAX_BOOKS, summary } from '../apps/web/swarm.js'

const bytes = new TextEncoder().encode('a'.repeat(CHUNK + 7))
const book = await bookMeta(new File([bytes], 'orchard.txt'))
const second = await bookMeta(new File(['a'], 'other.txt'))
const state = (r, b = book) => r.entries.get(b.id)?.state
const until = (t, fn) => t.waitFor(() => assert.ok(fn()), { interval: 1, timeout: 2000 })
function setup(locate) {
  const library = new Catalog()
  const env = { library, busy: false, published: [], reads: [] }
  const r = createReplicas({
    library,
    locate,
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

test('waiting copies prefer fewer direct sources, without interrupting a running copy', async (t) => {
  const e = setup()
  const gate = Promise.withResolvers()
  let signal
  e.busy = true
  e.add()
  e.add('peer:b')
  e.add('peer:c', second, {
    request: (_, index, abort) => {
      signal = abort
      return gate.promise
    },
  })
  e.add('rtc:remote', second)
  e.add('peer:invalid', second, { request: undefined })
  assert.ok(e.r.approve(book))
  assert.ok(e.r.approve(second))
  assert.equal(e.r.copies(second), 1)
  assert.equal(state(e.r), 'waiting')
  assert.equal(state(e.r, second), 'waiting')
  e.busy = false
  e.r.reconcile()
  await until(t, () => signal)
  assert.deepEqual(e.reads, [])
  e.add('peer:d', second)
  e.library.updateSource('peer:b', null)
  for (let i = 0; i < 10; i++) e.r.reconcile()
  assert.equal(signal.aborted, false)
  assert.equal(state(e.r, second), 'copying')
  assert.equal(state(e.r), 'waiting')
  gate.resolve(Uint8Array.of(97))
  await until(t, () => e.r.books().length === 2)
  assert.deepEqual(
    e.published.find((ids) => ids.length),
    [second.id],
  )
  assert.deepEqual(await e.r.readPiece({ id: second.id, index: 0 }), Uint8Array.of(97))
})

test('a changing repair count uses the original deadline and jitter without restarting the wait', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const random = t.mock.method(Math, 'random', () => 0.5)
  for (const returns of [false, true]) {
    const { r, add, library } = setup()
    add()
    add('peer:b')
    add('peer:c')
    assert.ok(r.approve(book))
    library.updateSource('peer:c', null)
    r.reconcile()
    t.mock.timers.tick(900)
    library.updateSource('peer:b', null)
    r.reconcile()
    t.mock.timers.tick(200)
    if (returns) add('peer:b')
    for (let i = 0; i < 10; i++) r.reconcile()
    const delay = returns ? 4000 : 1500
    t.mock.timers.tick(delay - 1101)
    assert.equal(state(r), 'standby')
    t.mock.timers.tick(1)
    assert.equal(state(r), 'copying')
    r.clear()
    await setImmediate()
  }
  assert.equal(random.mock.calls.length, 2)
})

test('a corrupt source is skipped on delayed repairs and repeated failures back off', async (t) => {
  const e = setup()
  const tried = []
  const bad = (key) =>
    e.add(key, second, {
      request: async () => {
        tried.push(key)
        return Uint8Array.of(0)
      },
    })
  bad('peer:a')
  assert.ok(e.r.approve(second))
  await until(t, () => state(e.r, second) === 'failed')
  t.mock.method(Math, 'random', () => 0.5)
  for (const delay of [7000, 13000]) {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
    if (delay === 7000) bad('peer:b')
    else {
      e.library.updateSource('peer:b', null)
      e.add('peer:c', second)
    }
    e.r.reconcile()
    t.mock.timers.tick(delay - 1)
    assert.equal(state(e.r, second), 'failed')
    assert.deepEqual(e.r.books(), [])
    t.mock.timers.tick(1)
    assert.equal(state(e.r, second), 'copying')
    t.mock.timers.reset()
    await until(t, () => state(e.r, second) !== 'copying')
  }
  assert.deepEqual(tried, ['peer:a', 'peer:b'])
  assert.deepEqual(e.reads, [['peer:c', second.id, 0]])
  assert.equal(state(e.r, second), 'ready')
})

test('losing the only replacement cancels its request even if the invalid source still advertises', async (t) => {
  const e = setup()
  e.add('peer:bad', second, { request: async () => Uint8Array.of(0) })
  assert.ok(e.r.approve(second))
  await until(t, () => state(e.r, second) === 'failed')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const gate = Promise.withResolvers()
  let signal
  e.add('peer:new', second, {
    request: (_, index, abort) => {
      signal = abort
      return gate.promise
    },
  })
  t.mock.timers.tick(8001)
  t.mock.timers.reset()
  await until(t, () => signal)
  e.library.updateSource('peer:new', null)
  e.r.reconcile()
  assert.ok(signal.aborted)
  gate.resolve(Uint8Array.of(97))
  await setImmediate()
  assert.equal(state(e.r, second), 'failed')
  assert.ok(e.published.every((ids) => !ids.length))
  await assert.rejects(e.r.readPiece({ id: second.id, index: 0 }))
})

test('lowering space retires newest reservations first, including a pending copy', async (t) => {
  const { r, add } = setup()
  add('peer:a', book)
  assert.ok(r.approve(book))
  await until(t, () => state(r) === 'ready')
  const hold = Promise.withResolvers()
  add('peer:b', second, { manifest: () => hold.promise })
  assert.ok(r.approve(second))
  assert.equal(state(r, second), 'copying')
  assert.equal(r.used(), book.size + 1)
  assert.throws(() => r.setCapacity(0))
  assert.equal(r.setCapacity(book.size), true)
  hold.resolve(second)
  await setImmediate()
  assert.equal(r.capacity, book.size)
  assert.equal(r.used(), book.size)
  assert.equal(state(r, second), undefined)
  assert.equal(r.approve(second), false)
  assert.deepEqual(
    r.books().map((b) => b.id),
    [book.id],
  )
})

// Let asynchronous hashing finish without advancing the repair clock.
async function settle(r, b) {
  const deadline = performance.now() + 2000
  while (state(r, b) === 'copying') {
    assert.ok(performance.now() < deadline, 'copy still pending')
    await setImmediate()
  }
}

test('a poisoned manifest cannot disqualify a healthy peer already present', async (t) => {
  t.mock.method(Math, 'random', () => 0.5)
  for (const withdraw of [true, false]) {
    const { r, library, add, reads, published } = setup()
    const manifests = []
    for (const key of ['peer:a', 'peer:b']) {
      add(key, summary(book), {
        async manifest() {
          manifests.push(key)
          return key === 'peer:a' ? { ...book, parts: book.parts.map(() => 'f'.repeat(64)) } : book
        },
      })
    }
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
    assert.ok(r.approve(book))
    await settle(r)
    assert.equal(state(r), 'failed')
    assert.deepEqual(manifests, ['peer:a'])
    assert.deepEqual([...new Set(reads.map(([key]) => key))], ['peer:a'])
    if (withdraw) library.updateSource('peer:a', null)
    r.reconcile()
    const delay = withdraw ? 2500 : 7000
    t.mock.timers.tick(delay - 1)
    assert.equal(state(r), 'failed')
    assert(published.every((ids) => !ids.length))
    t.mock.timers.tick(1)
    assert.equal(state(r), 'copying')
    t.mock.timers.reset()
    await until(t, () => state(r) === 'ready')
    assert.deepEqual(manifests, ['peer:a', 'peer:b'])
    assert.equal(r.copies(book), 2)
    assert.equal(reads.filter(([key]) => key === 'peer:b').length, book.parts.length)
    assert.deepEqual(r.books()[0].parts, book.parts)
    assert.deepEqual(await r.readPiece({ id: book.id, index: 1 }), bytes.slice(CHUNK))
  }
})

test('two failed advertisers cannot block a new source or trigger repeated attempts', async (t) => {
  const { r, add, reads, published } = setup()
  const tried = []
  function bad(key) {
    add(key, summary(second), {
      async manifest() {
        tried.push(key)
        return key === 'peer:a' ? { ...second, parts: [] } : second
      },
      async request() {
        tried.push('bad piece')
        return Uint8Array.of(0)
      },
    })
  }
  t.mock.method(Math, 'random', () => 0.5)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  bad('peer:a')
  assert.ok(r.approve(second))
  await settle(r, second)
  assert.equal(state(r, second), 'failed')
  bad('peer:b')
  t.mock.timers.tick(7000)
  await settle(r, second)
  for (let i = 0; i < 10; i++) {
    r.reconcile()
    t.mock.timers.tick(90000)
  }
  assert.equal(state(r, second), 'failed')
  assert.deepEqual(tried, ['peer:a', 'peer:b', 'bad piece'])
  add('peer:c', summary(second), {
    async manifest() {
      tried.push('peer:c')
      return second
    },
  })
  t.mock.timers.tick(12999)
  assert.equal(state(r, second), 'failed')
  assert(published.every((ids) => !ids.length))
  t.mock.timers.tick(1)
  assert.equal(state(r, second), 'copying')
  t.mock.timers.reset()
  await until(t, () => state(r, second) === 'ready')
  assert.deepEqual(tried, ['peer:a', 'peer:b', 'bad piece', 'peer:c'])
  assert.deepEqual(reads, [['peer:c', second.id, 0]])
  assert.deepEqual(await r.readPiece({ id: second.id, index: 0 }), Uint8Array.of(97))
})

test('only a missing approved digest gets a bounded lookup and withdrawal cancels it', async () => {
  const calls = []
  const { r, library, add } = setup(async (id, signal) => {
    calls.push({ id, signal })
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
  })
  for (const peer of ['peer:a', 'peer:b', 'peer:c']) add(peer)
  assert(r.approve(book))
  assert.equal(calls.length, 0)
  for (const peer of [...library.sources.keys()]) library.updateSource(peer, null)
  for (let n = 0; n < 50; n++) r.reconcile()
  assert.deepEqual(
    calls.map((x) => x.id),
    [book.id],
  )
  r.revoke(book.id)
  assert(calls[0].signal.aborted)
  await setImmediate()
  assert.equal(calls.length, 1)
  assert.deepEqual(r.books(), [])
})

test('equally scarce repairs use the smaller reservation first, within one local budget', async (t) => {
  const e = setup()
  e.busy = true
  e.r.setCapacity(book.size + second.size)
  for (const item of [book, second]) {
    for (const id of ['a', 'b', 'c']) e.add('peer:' + item.id + id, item)
    assert.ok(e.r.approve(item))
  }
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  for (const item of [book, second]) {
    for (const id of ['b', 'c']) e.library.updateSource('peer:' + item.id + id, null)
  }
  e.r.reconcile()
  t.mock.timers.tick(5001)
  assert.deepEqual(e.reads, [])
  assert.equal(e.r.used(), e.r.capacity)
  e.busy = false
  e.r.reconcile()
  await settle(e.r, second)
  await settle(e.r, book)
  assert.deepEqual(
    e.published.find((ids) => ids.length),
    [second.id],
  )
  assert.equal(e.r.books().length, 2)
})

test('an available full manifest saves a round trip between equivalent direct sources', async (t) => {
  const { add, r, reads } = setup()
  let calls = 0
  add('peer:compact', summary(second), {
    manifest: async () => {
      calls++
      return second
    },
  })
  add('peer:full', second)
  assert.ok(r.approve(second))
  await until(t, () => state(r, second) === 'ready')
  assert.equal(calls, 0)
  assert.deepEqual(reads, [['peer:full', second.id, 0]])
})

test('failed routes do not count and only a fresh connection can retry after backoff', async (t) => {
  const { add, r, reads } = setup()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const request = async () => Uint8Array.of(0)
  add('peer:a', second, { request })
  assert.ok(r.approve(second))
  await settle(r, second)
  assert.equal(r.copies(second), 0)
  add('peer:a', second, { request })
  t.mock.timers.tick(90000)
  assert.equal(state(r, second), 'failed')
  add('peer:a', second)
  t.mock.timers.tick(1999)
  assert.equal(state(r, second), 'failed')
  t.mock.timers.tick(1001)
  await settle(r, second)
  assert.deepEqual(reads, [['peer:a', second.id, 0]])
  assert.equal(r.copies(second), 2)
})

test('a new route with the same name must supply its own manifest before any piece', async (t) => {
  const { add, r, reads } = setup()
  const gate = Promise.withResolvers()
  let fresh = 0
  add('peer:a', summary(second), { manifest: () => gate.promise })
  assert.ok(r.approve(second))
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  add('peer:a', summary(second), {
    manifest: async () => {
      fresh++
      return second
    },
  })
  gate.resolve(second)
  await setImmediate()
  assert.deepEqual(reads, [])
  t.mock.timers.tick(2001)
  await settle(r, second)
  assert.equal(fresh, 1)
  assert.equal(state(r, second), 'ready')
})

test('target falls on stable channels and rises on demand or a new route without creating consent', (t) => {
  let clock = 0
  t.mock.method(performance, 'now', () => clock)
  const { library, r, add } = setup()
  add('peer:a')
  add('peer:b')
  add('peer:c')
  assert.ok(r.approve(book))
  const entry = r.entries.get(book.id)
  assert.equal(entry.target, 3)
  clock += 300001
  library.updateSource('peer:c', null)
  r.reconcile()
  assert.equal(entry.target, 2)
  assert.equal(entry.state, 'standby')
  library.updateSource('peer:waiting', { books: new Map(), wanted: book.id })
  r.reconcile()
  assert.equal(entry.target, 3)
  assert(entry.timer)
  library.updateSource('peer:waiting', null)
  r.reconcile()
  assert.equal(entry.target, 2)
  assert.equal(entry.timer, null)
  add('peer:a')
  assert.equal(entry.target, 3)
  r.revoke(book.id)
  r.reconcile()
  assert.equal(r.entries.size, 0)
})
