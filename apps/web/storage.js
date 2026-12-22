import {
  CHUNK,
  goodHash,
  publicBook,
  makeTransfer,
  acceptPiece,
  valid,
  bookMeta,
  sameContent,
} from './swarm.js'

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

// Require both the saved grant and a synchronously removable flag. A reload
// can discard the IndexedDB transaction before even its open callback runs.
const seedKey = (id) => 'openread.seed.' + id

function revoke(id) {
  try {
    localStorage.removeItem(seedKey(id))
  } catch {
    // Still attempt the IndexedDB update when browser settings block storage.
  }
}

function rememberSeed(id) {
  try {
    // Identical bytes can have different names. Each approval belongs only
    // to its own database write, even when two saves overlap.
    const token = crypto.randomUUID()
    localStorage.setItem(seedKey(id), token)
    return token
  } catch {
    return null
  }
}

export async function saveBook({ books, local, seeds }, id) {
  const book = books.get(id)
  const file = local.get(id)
  const sharingToken = seeds.has(id) ? rememberSeed(id) : null
  const put = (data) =>
    storage((store) =>
      store.put({
        ...book,
        file: data,
        sharing: !!sharingToken && seeds.has(id),
        sharingToken,
        sharingVersion: 2,
        requiresFlag: true,
      }),
    )
  try {
    await put(file)
  } catch (err) {
    // WebKit can reject Blob storage on file URLs but accept binary buffers.
    if (err.name !== 'UnknownError' && err.name !== 'DataCloneError') throw err
    const bytes = await file.arrayBuffer()
    if (local.get(id) === file) await put(bytes)
  }
  if (seeds.has(id) && !sharingToken) throw new Error('Sharing preference unavailable')
}

export function stopSharing(id) {
  revoke(id)
  return storage((store) => {
    const request = store.get(id)
    request.onsuccess = () => {
      if (request.result?.sharing) store.put({ ...request.result, sharing: false })
    }
    return request
  })
}

export function removeBook(id) {
  revoke(id)
  return storage((store) => store.delete(id))
}

// Through 0.28, stopping a personal copy of a bundled story could leave sharing
// enabled on disk. Pin both languages' original digests even if stories change.
const oldSamples = new Set([
  '11b74ee5e9dc52b889460a2128736be0c349f6fe5bdfc3a5ba9aa6da870a80e7',
  '239bb5dc6ce5b8079c6af86c1acdf78a06cf1e16e3bf490a7d3c2d2b05cdffe0',
  '38a0aab62e59c5d0b6ab7720de4ae04b3f013e1fff7536c278f37ed9ed140039',
  'a051587082fd2ab67e2f91641b601937d42945e9d0f7286916c21acf5a03aff6',
  '8371351fa47aa62705354816c6aab5479721e4d4f4e1f4d3808aa021f6735099',
  '45daec300e1a08332006d64ffd9f5aeb3671633c9d7cbcf138b4cbb1f3d03cef',
])

// Stored data may come from an older client. Revalidate each record separately
// so that one corrupt file cannot prevent recovery of the remaining books.
export async function* savedBooks() {
  const ids = await storage((store) => store.getAllKeys())
  for (const id of ids) {
    const record = await storage((store) => {
      const request = store.get(id)
      request.onsuccess = () => {
        const row = request.result
        if (row?.sharing !== true || !goodHash(id)) return
        if (oldSamples.has(id) && row.sharingVersion !== 2) {
          row.sharing = false
        } else if (!('requiresFlag' in row) && !('sharingToken' in row)) {
          // Migrate a saved grant before enabling the Stop button.
          row.sharingToken = rememberSeed(id)
          row.sharing = !!row.sharingToken
          row.requiresFlag = true
        } else {
          try {
            if (
              row.requiresFlag === true &&
              typeof row.sharingToken === 'string' &&
              row.sharingToken.length === 36 &&
              localStorage.getItem(seedKey(id)) === row.sharingToken
            )
              return
          } catch {
            // Without both records the file stays private.
          }
          row.sharing = false
        }
        store.put(row)
      }
      return request
    })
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
        saved = { book: publicBook(book), file, sharing: sharing === true }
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

export async function checkpointPiece(job, index) {
  if (!job.checkpoint || !job.onStorageFailure) return
  const { started, token } = job.checkpoint
  // Only temporary progress may time out. A delayed database open must
  // not recreate a checkpoint after the transfer has already finished.
  let timer
  try {
    await Promise.race([
      pieces((store) => {
        if (!job?.onStorageFailure) return { result: null }
        const bytes = job.bytes.slice(index * CHUNK, (index + 1) * CHUNK)
        return store.put({ id: [started, token, index], bytes })
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Checkpoint delayed')), 5000)
      }),
    ])
  } catch {
    job.onStorageFailure?.()
    job.onStorageFailure = null
  } finally {
    clearTimeout(timer)
    // An open request may outlive the timeout. Release the full file buffer.
    job = null
  }
}

export function forgetCheckpoint(job) {
  if (!job.checkpoint) return
  job.onStorageFailure = null
  try {
    sessionStorage.removeItem(key)
  } catch {
    /* Storage may have been revoked. */
  }
  const checkpoint = job.checkpoint
  pieces((store) => store.delete(range(checkpoint))).catch(() => {})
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
    const job = makeTransfer(publicBook(book), share === true)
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
