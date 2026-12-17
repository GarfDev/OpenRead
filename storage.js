import { CHUNK, makeTransfer, restorePiece, valid } from './swarm.js'

export function storage(operation, database = 'openread-p2p-v3') {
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
    const rows = await pieces((store) => store.getAll(range(job.checkpoint), book.parts.length))
    await Promise.all(rows.map(({ id, bytes }) => restorePiece(job, id[2], bytes)))
    return job
  } catch {
    // Storage can be disabled, full or cleared between visits.
    return
  }
}
