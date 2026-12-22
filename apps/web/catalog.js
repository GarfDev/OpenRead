import { searchTerms, searchText, bookTitle, byDate, inCategory } from './library.js'
import { CHUNK, MAX_BOOKS, goodHash, sameListing, sameContent, snapshot, type } from './swarm.js'

const MAX_OFFLINE_BOOKS = 500
const searchOnly = (source) => !!(source?.searchOnly || (source?.ephemeral && !source.synced))
const sameDescription = (a, b) =>
  a === b ||
  (!!a &&
    !!b &&
    a.name === b.name &&
    a.title === b.title &&
    a.genre === b.genre &&
    a.published === b.published &&
    JSON.stringify(a.edition) === JSON.stringify(b.edition))

// Own the local files and public source snapshots for one tab. Only complete,
// explicitly selected copies are eligible for either announcement or upload.
export class Catalog {
  books = new Map()
  local = new Map()
  seeds = new Set()
  sources = new Map()
  // Retain only a bounded history of unavailable listings. Live sources stay searchable.
  #offline = new Set()
  #ordered

  // Call only after the complete file has passed screening. A download can
  // finish after another action took the last seed slot.
  addVerified(book, file, { share = false } = {}) {
    this.#offline.delete(book.id)
    this.books.set(book.id, book)
    this.local.set(book.id, file)
    this.setSharing(book.id, share)
  }

  setSharing(id, share) {
    this.#ordered = null
    if (!share) {
      this.seeds.delete(id)
      return true
    }
    if (!this.local.has(id) || (!this.seeds.has(id) && this.seeds.size >= MAX_BOOKS)) return false
    this.seeds.add(id)
    return true
  }

  removeLocal(id) {
    this.#ordered = null
    this.seeds.delete(id)
    this.local.delete(id)
    const remaining = this.fullSource(id)
    if (remaining) {
      this.books.set(id, remaining)
      return
    }
    const previous = this.books.get(id)
    this.books.delete(id)
    for (const { partial } of this.sources.values()) {
      if (partial && sameContent(previous, partial.book)) {
        this.books.set(id, partial.book)
        break
      }
    }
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
    this.#ordered = null
    const previous = this.sources.get(key)
    // Keep the active result available when a later search replaces its page.
    if (
      (source?.origin || source?.rtcHost) &&
      source.revision &&
      source.revision === previous?.revision &&
      previous.books.has(activeId) &&
      !source.books.has(activeId)
    )
      source.books.set(activeId, previous.books.get(activeId))
    if (source) this.sources.set(key, source)
    else this.sources.delete(key)
    if (previous) {
      const removed = new Set(previous.books.keys())
      if (previous.partial) removed.add(previous.partial.book.id)
      for (const id of removed) {
        if (
          source?.books.has(id) ||
          source?.partial?.book.id === id ||
          this.local.has(id) ||
          id === activeId
        )
          continue
        const selected = this.books.get(id)
        const remaining = this.fullSource(id)
        if (remaining) {
          if (!sameDescription(selected, remaining)) this.books.set(id, remaining)
          continue
        }
        if (previous.origin || previous.ephemeral) this.books.delete(id)
        else this.#offline.add(id)
      }
      while (this.#offline.size > MAX_OFFLINE_BOOKS) {
        const id = this.#offline.values().next().value
        this.#offline.delete(id)
        if (id !== activeId && !this.local.has(id) && !this.fullSource(id)) this.books.delete(id)
      }
    }
    if (!source) return
    const reselect = !!previous && searchOnly(previous) !== searchOnly(source)
    for (const book of source.books.values()) this.remember(book, activeId, reselect)
    if (source.partial && !this.books.has(source.partial.book.id))
      this.remember(source.partial.book, activeId)
  }

  hasFullSource(id) {
    return !!this.fullSource(id)
  }

  fullSource(id) {
    const book = this.books.get(id)
    // A search page is transient. Keep the first attached catalog in
    // preference to a hit, regardless of which listing was refreshed last.
    let hit
    for (const source of this.sources.values()) {
      const item = source.books.get(id)
      if (!sameListing(book, item)) continue
      if (!searchOnly(source)) return item
      hit ??= item
    }
    return hit
  }

  remember(book, activeId, reselect) {
    this.#ordered = null
    const { id } = book
    const offline = this.#offline.delete(id)
    if (this.local.has(id) || activeId === id) return
    const known = this.books.get(id)
    if (!offline && sameListing(known, book)) {
      if (reselect || !sameDescription(known, book)) {
        const selected = this.fullSource(id)
        if (selected && !sameDescription(known, selected)) this.books.set(id, selected)
      }
      return
    }
    if (!offline && known && this.fullSource(id)) return
    this.books.set(id, book)
  }

  provenance(id) {
    const local = this.local.has(id)
    const book = this.books.get(id)
    if (!book) return 'offline'
    let origin = 'offline'
    for (const source of this.sources.values()) {
      const other = source.books.get(id)
      if (!sameListing(book, other)) continue
      if (!sameDescription(book, other)) return local ? 'localDifferent' : 'different'
      if (!searchOnly(source)) origin = 'source'
      else if (origin === 'offline') origin = 'search'
    }
    return local ? 'local' : origin
  }

  describe(book, { connected, activeId }) {
    const { id } = book
    const seeding = this.seeds.has(id)
    const downloading = activeId === id
    let seed = Number(connected && seeding)
    const rustSources = []
    let leech = Number(downloading)
    const partial = []
    for (const source of this.sources.values()) {
      if (source.wanted === id) leech++
      if (sameListing(book, source.books.get(id))) {
        seed++
        if (source.rtcHost) rustSources.push(source.rtcHost.slice(0, 12))
      } else if (sameContent(book, source.partial?.book) && source.partial.have.includes('1'))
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
      rustSources,
      local: this.local.has(id),
    }
  }

  // Keep one sorted view per tab. Typing only filters it and never repeats
  // source counts, date comparisons or locale sorting for unchanged records.
  rows(filters, session) {
    const { query, format, view, sort, direction, language } = filters
    const key = JSON.stringify([
      session.connected,
      session.activeId,
      sort,
      direction,
      language,
      this.books.size,
    ])
    if (this.#ordered?.key !== key) {
      const rows = this.sortedRows(session, sort, direction, language)
      this.#ordered = { key, rows }
    }
    const terms = searchTerms(query || '')
    const digest = goodHash(query)
    const partial = terms.length === 1 && /^[0-9a-f]{8,63}$/.test(query)
    return this.#ordered.rows.filter((row) => {
      if (
        digest
          ? row.id !== query
          : !(partial && row.id.includes(query)) &&
            !terms.every((term) => row.searchText.includes(term))
      )
        return false
      return (
        (!format || type(row.name) === format) && inCategory(row, filters) && matchesView(row, view)
      )
    })
  }

  sortedRows(session, sort, direction, language) {
    const rows = []
    for (const book of this.books.values()) {
      const row = this.describe(book, session)
      row.searchText = searchText(book)
      rows.push(row)
    }
    const byName = new Intl.Collator(language, { numeric: true }).compare
    return rows.sort((a, b) => {
      if (sort === 'name')
        return direction * byName(bookTitle(a), bookTitle(b)) || a.id.localeCompare(b.id)
      const result =
        sort === 'published' ? byDate(a, b, direction) : direction * (a[sort] - b[sort])
      return result || byName(bookTitle(a), bookTitle(b)) || a.id.localeCompare(b.id)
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
