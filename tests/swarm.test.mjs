import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import {
  CHUNK,
  bookMeta,
  makeTransfer,
  pickPiece,
  providers,
  readCatalog,
  readVerified,
  restorePiece,
  receive,
  valid,
} from '../swarm.js'
const raw = new Uint8Array(randomBytes(5 * CHUNK + 123))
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
test('after the original seed disappears, two partial copies can restore each other', async () => {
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
        return readVerified(other, book.id, i)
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
      assert.equal(readVerified(t, book.id, i), null)
      if (pid === 'bad') {
        invalid++
        return new Uint8Array(part(i).length)
      }
      return part(i)
    },
  })
  assert(invalid > 0)
  assert.deepEqual(t.bytes, raw)
  assert.deepEqual(readVerified(t, book.id, 5), part(5))
  assert.equal(readVerified(t, 'different', 5), null)
  t.share = false
  assert.equal(readVerified(t, book.id, 5), null)
  t.share = true
  t.controller.abort()
  assert.equal(readVerified(t, book.id, 5), null)
})
test('a download shares verified parts before the whole book completes only with consent', async () => {
  for (const consent of [true, false]) {
    const t = makeTransfer(book, consent)
    let shared = 0
    await receive(t, {
      peers: new Map([['a', seed()]]),
      request: async (_, i) => part(i),
      progress: (count) => {
        if (count >= book.parts.length) return
        const i = t.done.indexOf(1)
        if (readVerified(t, book.id, i)) shared++
      },
    })
    assert.equal(shared, consent ? book.parts.length - 1 : 0)
  }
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
  assert.equal(readVerified(job, fake.id, 0), null)
  await assert.rejects(receive(transfer(), { peers: new Map(), progress: noop }), /Thiếu/)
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

test('only intact checkpoint pieces can be advertised after a reload', async () => {
  const t = transfer()
  const corrupt = part(0)
  corrupt[0] ^= 1
  assert.equal(await restorePiece(t, 0, corrupt), false)
  assert.equal(await restorePiece(t, 0, part(0).slice(1)), false)
  assert.equal(await restorePiece(t, -1, part(0)), false)
  assert.equal(readVerified(t, book.id, 0), null)
  const last = book.parts.length - 1
  assert.equal(await restorePiece(t, last, part(last)), true)
  assert.deepEqual(readVerified(t, book.id, last), part(last))
})
