import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import {
  CHUNK,
  bookMeta,
  makeTransfer,
  MissingPiecesError,
  pickPiece,
  providers,
  readCatalog,
  acceptPiece,
  receive,
  valid,
} from '../apps/web/swarm.js'
const raw = new Uint8Array(
  Buffer.from(
    randomBytes(5 * CHUNK + 123)
      .toString('hex')
      .slice(0, 5 * CHUNK + 123),
  ),
)
const book = await bookMeta(new File([raw], 'sample.txt'))
const part = (i) => raw.slice(i * CHUNK, (i + 1) * CHUNK)
const seed = () => readCatalog({ books: [book] })
const partial = (have) => readCatalog({ books: [], wanted: book.id, partial: { book, have } })
const transfer = () => makeTransfer(book, true)
const noop = () => {}
test('bounds manifests, filenames, duplicates and partial bitmaps at the network edge', () => {
  assert(valid(book))
  for (const change of [
    { name: '../file.txt' },
    { name: 'a.pdf.exe' },
    { name: 'a\u202etxt.pdf' },
    { size: 0 },
    { size: CHUNK * 81 },
    { parts: ['a'] },
    { id: '?' },
    { size: NaN },
  ])
    assert.equal(readCatalog({ books: [{ ...book, ...change }] }), null)
  assert.equal(readCatalog({ books: [book, book] }), null)
  for (const mask of ['', '0101001', '00102?', '1', true]) assert.equal(partial(mask), null)
  assert.equal(
    readCatalog({ books: [book], wanted: book.id, partial: { book, have: '011000' } }),
    null,
  )
  assert.equal(readCatalog({ books: [], wanted: '', partial: { book, have: '111000' } }), null)
})
test('rare pieces win over common ones, requests are not duplicated, and unavailable peers are skipped', () => {
  const masks = new Map([
    ['a', '111'],
    ['b', '101'],
  ])
  const select = (pending = new Map(), bad = new Set()) =>
    pickPiece(masks, [0, 0, 0], pending, bad, () => 0.8)
  assert.equal(select().index, 1)
  assert.equal(select(new Map([[1, 'a']])).pid, 'b')
  assert.equal(select(new Map(), new Set(['a'])).pid, 'b')
  assert.equal(select(new Map(), new Set(['a', 'b'])), null)
})
test('a peer cannot replace pinned checksums', () => {
  const fake = { ...book, parts: book.parts.toReversed() }
  const peers = new Map([
    ['liar', readCatalog({ books: [fake] })],
    ['ok', seed()],
  ])
  assert.deepEqual([...providers(peers, book).keys()], ['ok'])
})
test('legacy peers can supply complementary partial copies', async () => {
  const a = transfer(),
    b = transfer()
  for (let i = 0; i < book.parts.length; i++) {
    const t = i % 2 ? a : b
    t.bytes.set(part(i), i * CHUNK)
    t.done[i] = 1
  }
  let requests = 0
  async function finish(me, other) {
    return receive(me, {
      peers: new Map([['other', partial(other.done.join(''))]]),
      request: async (_, i) => {
        requests++
        assert(other.done[i])
        return part(i)
      },
      progress: noop,
    })
  }
  await Promise.all([finish(a, b), finish(b, a)])
  assert.deepEqual(a.bytes, raw)
  assert.deepEqual(b.bytes, raw)
  assert.equal(requests, book.parts.length)
})
test('a bad source cannot poison a retry or expose unverified bytes', async () => {
  const t = transfer()
  const peers = new Map([
    ['bad', seed()],
    ['ok', seed()],
  ])
  let invalid = 0
  await receive(t, {
    peers,
    progress: noop,
    request: async (pid, i) => {
      assert.equal(t.done[i], 0)
      if (pid === 'bad') {
        invalid++
        return new Uint8Array(part(i).length)
      }
      return part(i)
    },
  })
  assert(invalid > 0)
  assert.deepEqual(t.bytes, raw)
  assert(t.done.every(Boolean))
})
test('invalid whole-file digest, empty swarm, and cancellation never report success', async () => {
  const fake = { ...book, id: '0'.repeat(64) }
  const job = makeTransfer(fake, true)
  await assert.rejects(
    receive(job, {
      peers: new Map([['bad', readCatalog({ books: [fake] })]]),
      request: async (_, i) => part(i),
      progress: noop,
    }),
    /SHA-256/,
  )
  assert(job.controller.signal.aborted)
  await assert.rejects(
    receive(transfer(), { peers: new Map(), progress: noop }),
    MissingPiecesError,
  )
  const aborted = transfer()
  aborted.controller.abort()
  await assert.rejects(receive(aborted, { peers: new Map(), progress: noop }), {
    name: 'AbortError',
  })
})

test('a source can return after a pause without repeating verified pieces', async () => {
  const t = transfer()
  const peers = new Map()
  t.done[0] = 1
  t.bytes.set(part(0))
  const requests = []
  const result = receive(t, {
    peers,
    progress: noop,
    waiting: noop,
    request: async (_, i) => {
      requests.push(i)
      return part(i)
    },
  })
  assert.equal(typeof t.wake, 'function')
  peers.set('new', seed())
  t.wake()
  await result
  assert(!requests.includes(0))
  assert.equal(requests.length, book.parts.length - 1)
  assert.deepEqual(t.bytes, raw)
})
test('transport failures are retried and cancelling a paused transfer wakes it immediately', async () => {
  const t = transfer()
  const peers = new Map([['a', seed()]])
  let failed = false
  await receive(t, {
    peers,
    progress: noop,
    waiting: noop,
    retryMs: 10,
    request: async (_, i) => {
      if (!failed) {
        failed = true
        throw Error('offline')
      }
      return part(i)
    },
  })
  assert.deepEqual(t.bytes, raw)
  const paused = transfer()
  const result = receive(paused, { peers: new Map(), progress: noop, waiting: noop })
  paused.controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  assert.equal(paused.wake, null)
})

test('only intact checkpoint pieces are eligible for recovery after a reload', async () => {
  const t = transfer()
  const corrupt = part(0)
  corrupt[0] ^= 1
  assert.equal(await acceptPiece(t, 0, corrupt), false)
  assert.equal(await acceptPiece(t, 0, part(0).slice(1)), false)
  assert.equal(await acceptPiece(t, -1, part(0)), false)
  assert.equal(t.done[0], 0)
  const last = book.parts.length - 1
  assert.equal(await acceptPiece(t, last, part(last)), true)
  assert.equal(t.done[last], 1)
})

test('cancellation during hashing leaves the piece uncommitted', async () => {
  const job = transfer()
  const pending = acceptPiece(job, 0, part(0))
  job.controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(job.done[0], 0)
  assert(job.bytes.every((byte) => byte === 0))
})

test('a corrupt introduction can rotate leaves twice without accepting a bad piece', async () => {
  const bytes = new TextEncoder().encode('verified')
  const item = await bookMeta(new File([bytes], 'verified.txt'))
  for (const fail of [false, true]) {
    let switches = 0
    const source = {
      books: new Map([[item.id, item]]),
      retryPiece: () => switches++,
      request: () => (fail || switches < 2 ? new Uint8Array(bytes.length) : bytes),
    }
    const job = makeTransfer(item, false)
    const pending = receive(job, { peers: new Map([['discovery', source]]), progress: () => {} })
    if (fail) await assert.rejects(pending, MissingPiecesError)
    else {
      await pending
      assert.deepEqual(job.bytes, bytes)
    }
    assert.equal(switches, 2)
  }
})

test('four corrupt pieces in flight spend one ticket rotation', async () => {
  let switches = 0
  const source = {
    books: new Map([[book.id, book]]),
    retryPiece: () => switches++,
    request: async (_, index) => {
      if (switches) return part(index)
      const data = part(index)
      data[0] ^= 1
      await new Promise((resolve) => setTimeout(resolve, 5 + index))
      return data
    },
  }
  const job = makeTransfer(book, false)
  await receive(job, { peers: new Map([['discovery', source]]), progress: () => {} })
  assert.equal(switches, 1)
  assert.deepEqual(job.bytes, raw)
})

test('constrained readers issue only two simultaneous reads and prefer a verified live route on ties', async () => {
  const hits = []
  let active = 0,
    peak = 0
  const source = (id) => ({
    ...seed(),
    async request(_, i) {
      hits.push(id)
      peak = Math.max(peak, ++active)
      await new Promise((resolve) => setImmediate(resolve))
      active--
      return part(i)
    },
  })
  const known = source('known')
  const get = (peers) =>
    receive(transfer(), { peers: new Map(peers), progress: noop, conserving: () => true })
  await get([['old', known]])
  assert.equal(peak, 2)
  hits.length = 0
  await get([
    ['new', source('new')],
    ['old', known],
  ])
  assert.equal(hits[0], 'known')
  assert(hits.includes('new'))
  hits.length = 0
  await get([
    ['new', source('new')],
    ['old', source('reconnected')],
  ])
  assert.equal(hits[0], 'new')
})

test('share authorized work by available windows, reassign when one listing leaves', async () => {
  for (const reverse of [false, true]) {
    const a = { ...seed(), pieceSlots: 1 },
      b = { ...seed(), pieceSlots: 2 }
    const entries = [
      ['first', a],
      ['second', b],
    ]
    const peers = new Map(reverse ? entries.reverse() : entries)
    const pending = [],
      initial = []
    const job = transfer()
    const done = receive(job, {
      peers,
      progress: noop,
      request: async (pid, i) => {
        if (peers.has('first')) {
          initial.push(pid)
          await new Promise((resolve) => pending.push(resolve))
        } else assert.equal(pid, 'second')
        return part(i)
      },
    })
    assert.deepEqual(initial.sort(), ['first', 'second', 'second'])
    peers.delete('first')
    for (const resume of pending) resume()
    assert.equal((await done).count, book.parts.length)
    assert.deepEqual(job.bytes, raw)
  }
})

test('slow progress writes use the same bounded window as downloads including the final write', async () => {
  for (const limit of [2, 4]) {
    let calls = 0,
      writes = 0,
      peak = 0
    const full = Promise.withResolvers(),
      hold = Promise.withResolvers()
    const finished = receive(transfer(), {
      peers: new Map([
        ['one', seed()],
        ['two', seed()],
      ]),
      conserving: () => limit === 2,
      request: (_, index) => {
        calls++
        return part(index)
      },
      async progress() {
        peak = Math.max(peak, ++writes)
        if (writes === limit) full.resolve()
        await hold.promise
        await new Promise((resolve) => setImmediate(resolve))
        writes--
      },
    })
    await full.promise
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(calls, limit)
    hold.resolve()
    await finished
    assert.equal(writes, 0)
    assert.equal(calls, book.parts.length)
    assert.equal(peak, limit)
  }
})
