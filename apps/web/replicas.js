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

export function createReplicas({ library, busy, changed, locate, conserving = () => false }) {
  const entries = new Map()
  const verified = new Map()
  let capacity = QUOTA
  let active,
    seeking,
    wake,
    nextLookup = 0

  function current(book, key, request) {
    const source = library.sources.get(key)
    const item = source?.books.get(book.id)
    if (
      typeof source?.request === 'function' &&
      (!request || source.request === request) &&
      matches(book, item) &&
      (item.parts ? valid(item) : typeof source.manifest === 'function')
    )
      return source
  }

  function candidates(book) {
    const peers = new Map()
    const failed = entries.get(book.id)?.failedPeers
    let advertised = 0
    for (const key of library.sources.keys()) {
      if (!key.startsWith('peer:')) continue
      const source = current(book, key)
      if (!source) continue
      advertised++
      if (failed?.get(key) !== source.request) peers.set(key, source)
    }
    // Preserve retry pacing even when an advertiser just failed.
    return { peers, count: Math.min(advertised, TARGET - 1) }
  }

  // Count observed paths, never owners. The target only defers a new
  // approved copy. It never deletes an existing one or approves another.
  function target(entry, peers) {
    const now = performance.now()
    if (
      entry.stable &&
      !entry.stable.every(([key, request]) => peers.get(key)?.request === request)
    )
      entry.stable = null
    if (!entry.stable && peers.size >= 2) {
      const routes = peers.entries()
      entry.stable = [routes.next().value, routes.next().value].map(([key, p]) => [key, p.request])
      entry.sinceStable = now
    }
    if (conserving()) return 2
    if (!entry.stable || now - entry.sinceStable < 300000) return TARGET
    for (const [key, peer] of library.sources) {
      if (key.startsWith('peer:') && peer.wanted === entry.book.id && !peers.has(key)) return TARGET
    }
    return 2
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
      candidates(book).peers.size +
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
    const count = candidates(book).peers.size
    if (reserved > capacity || !count) return false
    entries.set(book.id, {
      book: Object.freeze(summary(library.books.get(book.id))),
      state: count >= TARGET ? 'standby' : 'waiting',
      target: TARGET,
      attempts: 0,
      failedPeers: new Map(),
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

  function eligible({ entry, key, request }) {
    const { book } = entry
    const { peers } = candidates(book)
    return (
      entries.get(book.id) === entry &&
      !library.local.has(book.id) &&
      !busy() &&
      entries.size + library.seeds.size <= MAX_BOOKS &&
      peers.size < TARGET &&
      peers.get(key)?.request === request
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
        conserving,
        async request(_, index, signal) {
          const data = await current(pinned, key, task.request)?.request(book.id, index, signal)
          if (!current(pinned, key, task.request)) throw Error('Source withdrawn')
          return data
        },
        progress: () => {},
      })
      controller.signal.throwIfAborted()
      if (!eligible(task) || !current(pinned, key)) throw Error('Source unavailable')
      verified.set(book.id, job.bytes)
      entry.book = pinned
      entry.state = 'ready'
    } catch {
      if (entry.state === 'copying') {
        entry.state = 'failed'
        entry.failedPeers.set(key, task.request)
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
      active.entry.resume = busy()
      active.entry.state = active.entry.resume ? 'waiting' : 'standby'
      notify = true
      active.controller.abort()
    }
    let next
    const missing = []
    for (const entry of entries.values()) {
      // Catalog refreshes retain request, a rejoined peer gets a fresh route.
      for (const [key, request] of entry.failedPeers)
        if (library.sources.get(key)?.request !== request) entry.failedPeers.delete(key)
      if (entry.state === 'ready' || entry.state === 'copying') continue
      const { peers, count } = candidates(entry.book)
      if (!peers.size) missing.push(entry)
      else entry.misses = entry.due = 0
      const goal = target(entry, peers)
      if (goal !== entry.target) {
        entry.target = goal
        notify = true
      }
      if (!peers.size || peers.size >= goal) {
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
      // Among equally rare books resume interrupted work, then fit more into a short idle window.
      const cost = entry.resume ? 0 : entry.book.size
      if (
        !next ||
        peers.size < next.peers.size ||
        (peers.size === next.peers.size && cost < next.cost)
      )
        next = { entry, peers, cost }
    }
    if (next && !active && !busy()) {
      const { entry, peers } = next
      // A complete listing avoids a manifest round trip. Verification is identical.
      const key =
        [...peers.keys()].find((id) => peers.get(id).books.get(entry.book.id).parts) ??
        peers.keys().next().value
      entry.state = 'copying'
      entry.resume = false
      active = { entry, key, request: peers.get(key).request, controller: new AbortController() }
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
