import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Catalog } from '../apps/web/catalog.js'
import { bookMeta, CHUNK } from '../apps/web/swarm.js'
import { uploadReader } from '../apps/web/upload.js'

const file = new File(['a'.repeat(CHUNK + 3)], 'example.txt')
const book = await bookMeta(file)
const request = { id: book.id, index: 1 }

test('only valid, authorized pieces reserve payload bytes, including the short last piece', async () => {
  const library = new Catalog()
  library.addVerified(book, file)
  const charges = []
  const read = uploadReader(library, { books: () => [] }, (size) => charges.push(size))
  await assert.rejects(read(request))
  library.setSharing(book.id, true)
  for (const index of [-1, 0.5, 2, '0']) await assert.rejects(read({ ...request, index }))
  await assert.rejects(read(request, AbortSignal.abort()))
  assert.equal((await read({ ...request, index: 0 })).length, CHUNK)
  assert.equal((await read(request)).length, 3)
  assert.deepEqual(charges, [CHUNK, 3])
  const hold = Promise.withResolvers()
  const pending = uploadReader(library, { books: () => [] }, () => hold.promise)(request)
  library.setSharing(book.id, false)
  hold.resolve()
  await assert.rejects(pending, /withdrawn/)
})

test('a denied, replaced or cancelled replica reservation releases no bytes', async () => {
  let current = book,
    reads = 0
  const replicas = {
    books: () => [current],
    readPiece() {
      reads++
      return new Uint8Array(3)
    },
  }
  const reader = (authorize) => uploadReader(new Catalog(), replicas, authorize)
  await assert.rejects(
    reader(() => {
      throw Error('quota')
    })(request),
    /quota/,
  )
  await assert.rejects(
    reader(() => {
      current = { ...book }
    })(request),
    /withdrawn/,
  )
  const abort = new AbortController()
  await assert.rejects(reader(() => abort.abort())(request, abort.signal), /withdrawn/)
  assert.equal(reads, 0)
  assert.equal((await reader(() => {})(request)).length, 3)
  assert.equal(reads, 1)
})

test('simultaneous direct and replica reads keep their slots through I/O and shed load before billing', async () => {
  let limited = false,
    charged = 0,
    reads = 0
  const hold = Promise.withResolvers()
  const readPiece = async () => {
    reads++
    await hold.promise
    return new Uint8Array(CHUNK)
  }
  const library = new Catalog()
  library.addVerified(book, file)
  library.setSharing(book.id, true)
  library.readPiece = readPiece
  const replica = { ...book, id: 'copy' }
  const read = uploadReader(
    library,
    { books: () => [replica], readPiece },
    (n) => {
      charged += n
    },
    () => limited,
  )
  const direct = { id: book.id, index: 0 }
  const copy = { id: replica.id, index: 0 }
  assert.equal(charged, 0)
  const inFlight = [read(direct), read(copy)]
  await Promise.resolve()
  limited = true
  const overflow = read(copy).catch((error) => error)
  await Promise.resolve()
  assert.equal(reads, 2)
  assert.match((await overflow).message, /busy/)
  assert.equal(charged, 2 * CHUNK)
  limited = false
  for (let i = 0; i < 6; i++) inFlight.push(read(i % 2 ? direct : copy))
  await assert.rejects(read(direct), /busy/)
  assert.equal(reads, 8)
  assert.equal(charged, 8 * CHUNK)
  limited = true
  hold.resolve()
  await Promise.all(inFlight)
  library.readPiece = () => {
    throw Error('File unavailable')
  }
  await assert.rejects(read(direct), /unavailable/)
  await Promise.all([read(copy), read(copy)])
  assert.equal(charged, 11 * CHUNK)
})
