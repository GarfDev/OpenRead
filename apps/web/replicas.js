import {
  CHUNK,
  MAX_BOOKS,
  goodFile,
  goodHash,
  makeTransfer,
  receive,
  sameListing,
  summary,
  valid,
} from './swarm.js'

const QUOTA = 64 * 1024 * 1024
const TARGET = 3
const matches = (book, item) => item?.name === book.name && sameListing(book, item)

export function createReplicas({ library, busy, changed, locate }) {
  const entries = new Map()
  const verified = new Map()
  let capacity = QUOTA
  let active,
    seeking,
    wake,
    nextLookup = 0

  function current(book, key) {
    const source = library.sources.get(key)
    const item = source?.books.get(book.id)
    if (
      typeof source?.request === 'function' &&
      matches(book, item) &&
      (item.parts ? valid(item) : typeof source.manifest === 'function')
    )
      return source
  }

  function direct(book) {
    const peers = new Map()
    for (const key of library.sources.keys()) {
      if (!key.startsWith('peer:')) continue
      const source = current(book, key)
      if (source) peers.set(key, source)
    }
    return peers
  }

  function books() {
    const ready = []
    for (const { book, state } of entries.values()) {
      if (ready.length + library.seeds.size >= MAX_BOOKS) break
      if (state === 'ready' && !library.local.has(book.id)) ready.push(book)
    }
    return ready
  }

  function copies(book) {
    const own = library.seeds.has(book.id) ? library.books.get(book.id) : entries.get(book.id)?.book
    return (
      direct(book).size +
      Number((library.seeds.has(book.id) || verified.has(book.id)) && matches(book, own))
    )
  }

  function used() {
    let bytes = 0
    for (const entry of entries.values()) bytes += entry.book.size
    return bytes
  }

  function setCapacity(bytes) {
    if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > QUOTA)
      throw Error('Invalid space limit')
    capacity = bytes
    let reserved = used()
    if (reserved <= capacity) return false
    // A different tab lowered the limit. Retire the newest approvals first.
    for (const [id, entry] of [...entries].reverse()) {
      clearTimeout(entry.timer)
      entries.delete(id)
      verified.delete(id)
      reserved -= entry.book.size
      if (reserved <= capacity) break
    }
    reconcile(true)
    return true
  }

  function approve(book) {
    if (
      !goodFile(book) ||
      !goodHash(book.id) ||
      library.local.has(book.id) ||
      entries.has(book.id) ||
      !matches(book, library.books.get(book.id)) ||
      entries.size + library.seeds.size >= MAX_BOOKS
    )
      return false
    const reserved = book.size + used()
    const count = direct(book).size
    if (reserved > capacity || !count) return false
    entries.set(book.id, {
      book: Object.freeze(summary(library.books.get(book.id))),
      state: count >= TARGET ? 'standby' : 'waiting',
      attempts: 0,
      failedPeers: new Set(),
    })
    reconcile(true)
    return true
  }

  function revoke(id) {
    clearTimeout(entries.get(id)?.timer)
    if (!entries.delete(id)) return
    verified.delete(id)
    reconcile(true)
  }

  function clear() {
    for (const entry of entries.values()) clearTimeout(entry.timer)
    entries.clear()
    verified.clear()
    active?.controller.abort()
    seeking?.controller.abort()
    clearTimeout(wake)
    changed()
  }

  function candidates(entry) {
    const peers = direct(entry.book)
    // Keep the existing retry delay, but never count known failures toward the target.
    const count = Math.min(peers.size, TARGET - 1)
    for (const key of entry.failedPeers) {
      peers.delete(key)
      if (!library.sources.has(key)) entry.failedPeers.delete(key)
    }
    return { peers, count }
  }

  function eligible({ entry, key }) {
    const { book } = entry
    const { peers } = candidates(entry)
    return (
      entries.get(book.id) === entry &&
      !library.local.has(book.id) &&
      !busy() &&
      entries.size + library.seeds.size <= MAX_BOOKS &&
      peers.size < TARGET &&
      peers.has(key)
    )
  }

  async function copy(task) {
    const { entry, controller, key } = task
    const { book } = entry
    try {
      // Keep the manifest and every piece on one source so failures are attributable.
      const source = current(book, key)
      const item = source.books.get(book.id)
      const manifest = await (item.parts ? item : source.manifest(book.id, controller.signal))
      controller.signal.throwIfAborted()
      if (
        !valid(manifest) ||
        !matches(book, manifest) ||
        !eligible(task) ||
        !current(manifest, key)
      )
        throw Error('Source unavailable')
      // Never keep a mutable part list from a remote catalog.
      const pinned = Object.freeze({ ...book, parts: Object.freeze([...manifest.parts]) })
      const job = makeTransfer(pinned, false)
      job.controller = controller
      await receive(job, {
        peers: new Map([[key, source]]),
        async request(_, index, signal) {
          const data = await current(pinned, key)?.request(book.id, index, signal)
          if (!current(pinned, key)) throw Error('Source withdrawn')
          return data
        },
        progress: () => {},
      })
      controller.signal.throwIfAborted()
      if (!eligible(task) || !current(pinned, key)) throw Error('Source unavailable')
      verified.set(book.id, job.bytes)
      entry.book = pinned
      entry.failedPeers.clear()
      entry.state = 'ready'
    } catch {
      if (entry.state === 'copying') {
        entry.state = 'failed'
        entry.failedPeers.add(key)
        entry.attempts++
      }
    } finally {
      active = null
      reconcile(true)
    }
  }

  function schedule(entry, count) {
    if (entry.timer && entry.count === count) return
    // Keep one deadline origin and jitter sample across source-count changes.
    if (!entry.timer) {
      entry.since = Date.now()
      entry.jitter = Math.random()
    }
    clearTimeout(entry.timer)
    entry.count = count
    const base = count === 1 ? 1000 : 3000
    const delay = Math.min(60000, base * 2 ** entry.attempts) + entry.jitter * count * 1000
    const elapsed = Math.max(0, Date.now() - entry.since)
    entry.timer = setTimeout(
      () => {
        entry.timer = null
        if (entries.get(entry.book.id) !== entry) return
        entry.state = 'waiting'
        reconcile(true)
      },
      Math.max(0, delay - elapsed),
    )
  }

  // Losing all direct sources never authorizes a different listing. Only
  // seek the pre-approved digest and let normal catalog validation admit it.
  function seek(missing) {
    if (!locate) return
    clearTimeout(wake)
    if (seeking && (busy() || active || !missing.includes(seeking.entry)))
      seeking.controller.abort()
    if (seeking || active || busy() || !missing.length) return
    const entry = missing.reduce((a, b) => ((a.due ?? 0) <= (b.due ?? 0) ? a : b))
    const delay = Math.max(entry.due ?? 0, nextLookup) - Date.now()
    if (delay > 0) {
      wake = setTimeout(() => reconcile(), delay)
      wake.unref?.()
      return
    }
    const controller = new AbortController()
    seeking = { entry, controller }
    nextLookup = Date.now() + 3000
    entry.misses = Math.min(5, (entry.misses ?? 0) + 1)
    entry.due = Date.now() + 3000 * 2 ** entry.misses
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)])
    locate(entry.book.id, signal)
      .catch(() => false)
      .finally(() => {
        seeking = null
        reconcile()
      })
  }

  function reconcile(notify = false) {
    // Personal files always take priority over reserved replica slots.
    let slots = MAX_BOOKS - library.seeds.size
    for (const id of entries.keys()) {
      if (!library.local.has(id) && slots-- > 0) continue
      clearTimeout(entries.get(id).timer)
      entries.delete(id)
      verified.delete(id)
      notify = true
    }
    if (active && !active.controller.signal.aborted && !eligible(active)) {
      active.entry.state = busy() ? 'waiting' : 'standby'
      notify = true
      active.controller.abort()
    }
    let next
    const missing = []
    for (const entry of entries.values()) {
      if (entry.state === 'ready' || entry.state === 'copying') continue
      const { peers, count } = candidates(entry)
      if (!peers.size) missing.push(entry)
      else entry.misses = entry.due = 0
      if (!peers.size || peers.size >= TARGET) {
        clearTimeout(entry.timer)
        entry.timer = null
        if (!peers.size && entry.attempts) entry.state = 'failed'
        else if (entry.state === 'waiting') entry.state = 'standby'
        continue
      }
      if (entry.state !== 'waiting') {
        schedule(entry, count)
        continue
      }
      // Map order breaks ties. A rarer arrival never interrupts a running copy.
      if (!next || peers.size < next.size)
        next = { entry, key: peers.keys().next().value, size: peers.size }
    }
    if (next && !active && !busy()) {
      next.entry.state = 'copying'
      active = { ...next, controller: new AbortController() }
      copy(active)
      notify = true
    }
    seek(missing)
    if (notify) changed()
  }

  async function readPiece({ id, index } = {}) {
    const bytes = verified.get(id)
    if (
      !bytes ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= Math.ceil(bytes.length / CHUNK) ||
      !books().some((book) => book.id === id)
    )
      throw Error('Piece unavailable')
    return bytes.slice(index * CHUNK, (index + 1) * CHUNK)
  }

  return {
    approve,
    revoke,
    clear,
    reconcile,
    entries,
    readPiece,
    books,
    copies,
    used,
    setCapacity,
    get capacity() {
      return capacity
    },
  }
}
