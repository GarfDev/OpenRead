import { CHUNK, makeTransfer, acceptPiece, valid, bookMeta, sameContent } from './swarm.js'

import { classification } from './library.js'

function storage(operation, database = 'openread-p2p-v3') {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(database, 1)
    open.onupgradeneeded = () => open.result.createObjectStore('books', { keyPath: 'id' })
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('books', 'readwrite')
      let request
      try {
        request = operation(tx.objectStore('books'))
      } catch (err) {
        db.close()
        reject(err)
        return
      }
      tx.oncomplete = () => {
        db.close()
        resolve(request.result)
      }
      tx.onabort = () => {
        db.close()
        reject(tx.error)
      }
    }
  })
}

export async function saveBook({ books, local, seeds }, id) {
  const book = books.get(id)
  const file = local.get(id)
  const put = (data) =>
    storage((store) => store.put({ ...book, file: data, sharing: seeds.has(id) }))
  try {
    await put(file)
  } catch (err) {
    // WebKit can reject Blob storage on file URLs but accept binary buffers.
    if (err.name !== 'UnknownError' && err.name !== 'DataCloneError') throw err
    const bytes = await file.arrayBuffer()
    if (local.get(id) === file) await put(bytes)
  }
}

export function stopSharing(id) {
  return storage((store) => {
    const request = store.get(id)
    request.onsuccess = () => {
      if (request.result?.sharing) store.put({ ...request.result, sharing: false })
    }
    return request
  })
}

export const removeBook = (id) => storage((store) => store.delete(id))

// Stored data may come from an older client. Revalidate each record separately
// so that one corrupt file cannot prevent recovery of the remaining books.
export async function* savedBooks() {
  const ids = await storage((store) => store.getAllKeys())
  for (const id of ids) {
    const record = await storage((store) => store.get(id))
    if (!record) continue
    let saved = null
    try {
      const { file: data, sharing, ...book } = record
      const file = data instanceof ArrayBuffer ? new Blob([data]) : data
      if (
        valid(book) &&
        file instanceof Blob &&
        file.size === book.size &&
        sameContent(book, await bookMeta(new File([file], book.name)))
      ) {
        saved = { book: { ...book, ...classification(book) }, file, sharing: sharing === true }
      }
    } catch {
      // A failed file read or screening leaves this record unavailable.
    }
    yield saved
  }
}

// Keep partial bytes separate from completed files. Each tab remembers only
// its active transfer. Abandoned checkpoints are pruned on a later visit.
const key = 'openread-p2p-v3-pending'
const ttl = 24 * 60 * 60 * 1000
const pieces = (operation) => storage(operation, key)
const range = ({ started, token }) =>
  IDBKeyRange.bound([started, token, 0], [started, token, Number.MAX_SAFE_INTEGER])

export function beginCheckpoint(job, onFailure) {
  try {
    const session = job.checkpoint ?? { started: Date.now(), token: crypto.randomUUID() }
    sessionStorage.setItem(key, JSON.stringify({ ...session, book: job.book, share: job.share }))
    job.checkpoint = session
    job.onStorageFailure = onFailure
  } catch {
    onFailure()
  }
}

export function checkpointPiece(job, index) {
  if (!job.checkpoint || !job.onStorageFailure) return
  const { started, token } = job.checkpoint
  const bytes = job.bytes.slice(index * CHUNK, (index + 1) * CHUNK)
  pieces((store) => store.put({ id: [started, token, index], bytes })).catch(() => {
    job.onStorageFailure?.()
    job.onStorageFailure = null
  })
}

export function forgetCheckpoint(job) {
  if (!job.checkpoint) return
  job.onStorageFailure = null
  try {
    sessionStorage.removeItem(key)
  } catch {
    /* Storage may have been revoked. */
  }
  pieces((store) => store.delete(range(job.checkpoint))).catch(() => {})
}

export async function restoreCheckpoint() {
  const cutoff = Date.now() - ttl
  pieces((store) => store.delete(IDBKeyRange.upperBound([cutoff, []]))).catch(() => {})
  try {
    const data = JSON.parse(sessionStorage.getItem(key))
    if (!data) return
    const { started, token, book, share } = data
    if (
      !Number.isSafeInteger(started) ||
      started <= cutoff ||
      started > Date.now() ||
      typeof token !== 'string' ||
      !valid(book)
    ) {
      sessionStorage.removeItem(key)
      return
    }
    const job = makeTransfer(book, share === true)
    job.checkpoint = { started, token }
    // Restore bounded batches instead of allocating a second full book.
    const batch = 16
    for (let i = 0; i < book.parts.length; i += batch) {
      const end = Math.min(i + batch, book.parts.length) - 1
      const bounds = IDBKeyRange.bound([started, token, i], [started, token, end])
      const rows = await pieces((store) => store.getAll(bounds, batch))
      await Promise.all(rows.map(({ id, bytes }) => acceptPiece(job, id[2], bytes)))
    }
    return job
  } catch {
    // Storage can be disabled, full or cleared between visits.
    return
  }
}
