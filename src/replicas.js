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
  let active

  function current(book, key) {
    const source = library.sources.get(key)
    const item = source?.books.get(book.id)
    if (matches(book, item) && (item.parts ? valid(item) : typeof source.manifest === 'function'))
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
    let reserved = book.size
    for (const entry of entries.values()) reserved += entry.book.size
    const count = direct(book).size
    if (reserved > QUOTA || !count) return false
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

  function eligible(entry) {
    const { book } = entry
    const count = direct(book).size
    return (
      entries.get(book.id) === entry &&
      !library.local.has(book.id) &&
      !busy() &&
      entries.size + library.seeds.size <= MAX_BOOKS &&
      count > 0 &&
      count < TARGET
    )
  }

  async function copy(entry, controller) {
    const { book } = entry
    const peers = direct(book)
    try {
      for (const [key, source] of peers) {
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
      if (!eligible(entry)) throw Error('Source unavailable')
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
      if (!eligible(entry) || ![...peers.keys()].some((key) => current(pinned, key)))
        throw Error('Source unavailable')
      verified.set(book.id, job.bytes)
      entry.book = pinned
      entry.state = 'ready'
    } catch {
      if (entry.state === 'copying') {
        entry.state = 'failed'
        entry.failedPeers = new Set(peers.keys())
        entry.attempts++
      }
    } finally {
      active = null
      reconcile(true)
    }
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
    if (active && !active.controller.signal.aborted && !eligible(active.entry)) {
      active.entry.state = busy() ? 'waiting' : 'standby'
      notify = true
      active.controller.abort()
    }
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
      if (entry.state === 'waiting' || entry.timer) continue
      const delay = Math.min(60000, 3000 * 2 ** entry.attempts) + Math.random() * 2000
      entry.timer = setTimeout(() => {
        entry.timer = null
        if (entries.get(entry.book.id) !== entry) return
        entry.state = 'waiting'
        reconcile(true)
      }, delay)
    }
    if (!active && !busy()) {
      for (const entry of entries.values()) {
        if (entry.state !== 'waiting' || !eligible(entry)) continue
        entry.failedPeers = null
        entry.state = 'copying'
        active = { entry, controller: new AbortController() }
        copy(entry, active.controller)
        notify = true
        break
      }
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

  return { approve, revoke, clear, reconcile, entries, readPiece, books, copies }
}
