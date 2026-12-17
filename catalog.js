import { byDate, inCategory } from './library.js'
import { CHUNK, MAX_BOOKS, goodHash, sameContent, snapshot, type } from './swarm.js'

const MAX_PEER_BOOKS = 500

// Own the local files and public source snapshots for one tab. Only complete,
// explicitly selected copies are eligible for either announcement or upload.
export class Catalog {
  books = new Map()
  local = new Map()
  seeds = new Set()
  samples = new Set()
  sources = new Map()
  // Bound unsolicited peer entries separately. A large HTTP library cannot crowd out WebRTC.
  #peerBooks = new Set()

  // Call only after the complete file has passed screening. A download can
  // finish after another action took the last seed slot.
  addVerified(book, file, { share = false, sample = false } = {}) {
    this.#peerBooks.delete(book.id)
    this.books.set(book.id, book)
    this.local.set(book.id, file)
    if (sample) this.samples.add(book.id)
    this.setSharing(book.id, share)
  }

  setSharing(id, share) {
    if (!share) {
      this.seeds.delete(id)
      return true
    }
    if (!this.local.has(id) || (!this.seeds.has(id) && this.seeds.size >= MAX_BOOKS)) return false
    this.seeds.add(id)
    return true
  }

  removeLocal(id) {
    this.seeds.delete(id)
    this.local.delete(id)
    this.samples.delete(id)
  }

  announcement(wanted = '') {
    return snapshot(
      [...this.seeds].map((id) => this.books.get(id)),
      wanted,
    )
  }

  async readPiece({ id, index } = {}) {
    const book = this.books.get(id)
    const file = this.local.get(id)
    if (
      !goodHash(id) ||
      !Number.isInteger(index) ||
      index < 0 ||
      !this.seeds.has(id) ||
      !file ||
      !book ||
      index >= book.parts.length
    )
      throw Error('Piece unavailable')
    const bytes = await file.slice(index * CHUNK, (index + 1) * CHUNK).arrayBuffer()
    if (!this.seeds.has(id) || this.local.get(id) !== file) throw Error('Piece withdrawn')
    return new Uint8Array(bytes)
  }

  // A new source cannot replace the manifest of a local or active transfer.
  updateSource(key, source, activeId) {
    const previous = this.sources.get(key)
    if (source) this.sources.set(key, source)
    else this.sources.delete(key)
    if (previous?.origin) {
      for (const id of previous.books.keys()) {
        if (
          !source?.books.has(id) &&
          !this.local.has(id) &&
          id !== activeId &&
          !this.hasFullSource(id)
        ) {
          this.books.delete(id)
          this.#peerBooks.delete(id)
        }
      }
    }
    if (!source) return
    for (const book of source.books.values()) this.remember(book, activeId, !!source.origin)
    if (source.partial && !this.books.has(source.partial.book.id))
      this.remember(source.partial.book, activeId)
  }

  hasFullSource(id) {
    const book = this.books.get(id)
    for (const source of this.sources.values()) {
      if (sameContent(book, source.books.get(id))) return true
    }
    return false
  }

  remember(book, activeId, fromHost = false) {
    const { id } = book
    if (this.local.has(id) || activeId === id) return
    const known = this.books.get(id)
    if (sameContent(known, book)) {
      known.genre ||= book.genre
      known.published ||= book.published
      return
    }
    if (known && this.hasFullSource(id)) return
    if (!known && !fromHost && this.#peerBooks.size >= MAX_PEER_BOOKS) {
      const stale = [...this.#peerBooks].find(
        (key) => !this.local.has(key) && key !== activeId && !this.hasFullSource(key),
      )
      if (!stale) return
      this.books.delete(stale)
      this.#peerBooks.delete(stale)
    }
    if (!known && !fromHost) this.#peerBooks.add(id)
    this.books.set(id, book)
  }

  describe(book, { connected, activeId }) {
    const { id } = book
    const seeding = this.seeds.has(id)
    const downloading = activeId === id
    let seed = Number(connected && seeding)
    let leech = Number(downloading)
    const partial = []
    for (const source of this.sources.values()) {
      if (source.wanted === id) leech++
      if (sameContent(book, source.books.get(id))) seed++
      else if (sameContent(book, source.partial?.book) && source.partial.have.includes('1'))
        partial.push(source.partial.have)
    }
    const available =
      seed > 0 ||
      (partial.length > 0 && book.parts.every((_, i) => partial.some((mask) => mask[i] === '1')))
    return {
      ...book,
      seed,
      leech,
      seeding,
      downloading,
      available,
      partialCount: partial.length,
      local: this.local.has(id),
      sample: this.samples.has(id),
    }
  }

  rows(filters, session) {
    const { query, format, view, sort, direction, language } = filters
    const rows = []
    for (const book of this.books.values()) {
      if (!inCategory(book, filters)) continue
      if (query && !(book.name + ' ' + book.id).toLowerCase().includes(query)) continue
      if (format && type(book.name) !== format) continue
      const row = this.describe(book, session)
      if (matchesView(row, view)) rows.push(row)
    }
    const byName = new Intl.Collator(language).compare
    return rows.sort((a, b) => {
      if (sort === 'name') return direction * byName(a.name, b.name)
      const result =
        sort === 'published' ? byDate(a, b, direction) : direction * (a[sort] - b[sort])
      return result || byName(a.name, b.name)
    })
  }
}

function matchesView(book, view) {
  switch (view) {
    case 'all':
      return true
    case 'mine':
      return book.seeding
    case 'rare':
      return book.seed === 1
    case 'hot':
      return book.seed > 1
    case 'local':
      return book.local
    case 'offline':
      return !book.local && !book.available
    default:
      return false
  }
}
