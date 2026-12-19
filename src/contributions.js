import { CHUNK } from './swarm.js'

const MiB = 1024 * 1024
const defaults = { enabled: false, space: 64 * MiB, rate: MiB, daily: 1024 * MiB }
const burst = CHUNK * 1000 // millibytes, so frequent refills don't lose fractional bytes
const between = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max
const utc = (ms) => new Date(ms).toISOString().slice(0, 10)

function settings({ enabled, space, rate, daily }) {
  if (
    typeof enabled !== 'boolean' ||
    !between(space, MiB, 64 * MiB) ||
    !between(rate, 256 * 1024, 64 * MiB) ||
    !between(daily, MiB, 1048576 * MiB)
  )
    throw Error('Invalid contribution limits')
  return { enabled, space, rate, daily }
}

function update(rows, limits, size, initial) {
  const now = Date.now()
  const saved = rows.length ? rows[0] : { ...defaults, bytes: 0, at: now, credit: burst }
  const previous = settings(saved)
  const { at, credit, bytes } = saved
  if (
    rows.length > 1 ||
    Object.keys(saved).length !== 7 ||
    !between(at, 0, now) ||
    !between(credit, 0, burst) ||
    !between(bytes, 0, 1048576 * MiB)
  )
    throw Error('Invalid contribution usage or clock rollback')

  // Compare only the four editable fields inside the reservation transaction.
  if (initial && Object.keys(previous).some((key) => initial[key] !== previous[key]))
    return { result: null }

  const day = utc(now)
  const rollover = utc(at) !== day
  const result = { ...(limits ?? previous), bytes: rollover ? 0 : bytes, day }
  // Refill at the old rate even on Save. Neither Save nor midnight grants a new burst.
  let available = Math.min(burst, credit + (now - at) * previous.rate)
  if (size && previous.enabled) {
    if (result.bytes + size > previous.daily) throw Error('Daily upload limit reached')
    if (available < size * 1000)
      return { wait: Math.ceil((size * 1000 - available) / previous.rate) }
    available -= size * 1000
    result.bytes += size
  }
  if (limits || (previous.enabled && (size || rollover))) {
    const record = { ...(limits ?? previous), bytes: result.bytes, at: now, credit: available }
    return { result, record }
  }
  return { result }
}

// Serialize settings and reservations across tabs. Never hold the transaction while pacing.
function run({ limits, size, signal, initial, approved } = {}) {
  return new Promise((resolve, reject) => {
    const deadline = performance.now() + 7000
    const timer = setTimeout(() => finish(Error('Contribution timeout')), 7000)
    let done = false,
      retry
    function cancel() {
      finish(signal.reason || Error('Upload cancelled'))
    }
    function finish(error, value) {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(retry)
      signal?.removeEventListener('abort', cancel)
      if (error !== null) reject(error)
      else resolve(value)
    }
    function stopped() {
      if (!done && performance.now() >= deadline) finish(Error('Contribution timeout'))
      return done
    }
    function transact(db) {
      const tx = db.transaction('budget', 'readwrite', { durability: 'strict' })
      tx.onabort = () => finish(tx.error ?? Error('Contribution transaction aborted'))
      const store = tx.objectStore('budget')
      const read = store.getAll(undefined, 2)
      read.onsuccess = () => {
        if (stopped()) return
        try {
          // A queued piece can lose its seed, replica or room while waiting for credit.
          if (approved && !approved()) throw Error('Piece withdrawn')
          const { record, wait, result } = update(read.result, limits, size, initial)
          if (record) store.put(record, 1)
          tx.oncomplete = () => {
            if (stopped()) return
            if (wait) retry = setTimeout(attempt, wait)
            else finish(null, result)
          }
        } catch (error) {
          finish(error)
        }
      }
    }
    function attempt() {
      if (stopped()) return
      try {
        const open = indexedDB.open('openread-contributions', 1)
        open.onupgradeneeded = () => open.result.createObjectStore('budget')
        open.onerror = () => finish(open.error ?? Error('Contribution storage unavailable'))
        open.onblocked = () => finish(Error('Contribution storage blocked'))
        open.onsuccess = () => {
          const db = open.result
          try {
            if (stopped()) return
            transact(db)
          } catch (error) {
            finish(error)
          } finally {
            db.close()
          }
        }
      } catch (error) {
        finish(error)
      }
    }
    if (signal?.aborted) return cancel()
    signal?.addEventListener('abort', cancel, { once: true })
    attempt()
  })
}

export async function readContribution() {
  return run()
}

export async function saveContribution(limits, initial) {
  return run({ limits: settings(limits), initial: initial && settings(initial) })
}

let pending = 0
export async function authorizeUpload(size, signal, approved) {
  if (!between(size, 1, CHUNK) || pending >= 8) throw Error('Invalid or busy upload')
  pending++
  try {
    return await run({ size, signal, approved })
  } finally {
    pending--
  }
}
