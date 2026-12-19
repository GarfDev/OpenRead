import {
  CHUNK,
  MAX_BOOKS,
  goodFile,
  goodHash,
  makeTransfer,
  receive,
  resolveManifest,
  sameListing,
  summary,
  valid,
} from './swarm.js'

const QUOTA = 64 * 1024 * 1024
const TARGET = 3
const matches = (book, item) => item?.name === book.name && sameListing(book, item)

export function createReplicas({ library, busy, changed }) {
  const entries = new Map()
  const verified = new Map()
  let capacity = QUOTA
  let active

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
    changed()
  }

  function eligible({ entry, sources }) {
    const { book } = entry
    const live = direct(book)
    return (
      entries.get(book.id) === entry &&
      !library.local.has(book.id) &&
      !busy() &&
      entries.size + library.seeds.size <= MAX_BOOKS &&
      live.size < TARGET &&
      [...live.keys()].some((key) => sources.has(key) && !entry.failedPeers?.has(key))
    )
  }

  async function copy(task) {
    const { entry, controller, sources } = task
    const { book } = entry
    const peers = new Map()
    try {
      for (const [key, source] of sources) {
        if (entry.failedPeers?.has(key)) continue
        peers.set(key, {
          books: source.books,
          async manifest(id, signal) {
            const full = await current(book, key)?.manifest(id, signal)
            if (matches(book, full) && current(book, key)) return full
          },
        })
      }
      const manifest = await resolveManifest(book, peers, controller.signal)
      controller.signal.throwIfAborted()
      if (!eligible(task)) throw Error('Source unavailable')
      // Never keep a mutable part list from a remote catalog.
      const pinned = Object.freeze({ ...book, parts: Object.freeze([...manifest.parts]) })
      const job = makeTransfer(pinned, false)
      job.controller = controller
      await receive(job, {
        peers,
        async request(key, index, signal) {
          const data = await current(pinned, key)?.request(book.id, index, signal)
          if (!current(pinned, key)) throw Error('Source withdrawn')
          return data
        },
        progress: () => {},
      })
      controller.signal.throwIfAborted()
      if (!eligible(task) || ![...peers.keys()].some((key) => current(pinned, key)))
        throw Error('Source unavailable')
      verified.set(book.id, job.bytes)
      entry.book = pinned
      entry.failedPeers = null
      entry.state = 'ready'
    } catch {
      if (entry.state === 'copying') {
        entry.state = 'failed'
        entry.failedPeers = new Set(sources.keys())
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
    for (const entry of entries.values()) {
      if (entry.state === 'ready' || entry.state === 'copying') continue
      const sources = direct(entry.book)
      if (!sources.size || sources.size >= TARGET) {
        clearTimeout(entry.timer)
        entry.timer = null
        if (entry.state === 'waiting') entry.state = 'standby'
        continue
      }
      // Never loop on invalid data. Retry a failed copy only with a new source.
      if (entry.failedPeers && ![...sources.keys()].some((key) => !entry.failedPeers.has(key))) {
        clearTimeout(entry.timer)
        entry.timer = null
        entry.state = 'failed'
        continue
      }
      if (entry.state !== 'waiting') {
        schedule(entry, sources.size)
        continue
      }
      // Map order breaks ties. A rarer arrival never interrupts a running copy.
      if (!next || sources.size < next.sources.size) next = { entry, sources }
    }
    if (next && !active && !busy()) {
      next.entry.state = 'copying'
      active = { ...next, controller: new AbortController() }
      copy(active)
      notify = true
    }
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
