import { searchText, searchTerms } from './library.js'
import { hash, ROUTING_BYTES } from './peer-index.js'
import { goodHash } from './swarm.js'

function grams(text) {
  const out = new Set()
  for (const word of text.split(/\s+/u)) {
    const chars = Array.from(word)
    for (let i = 2; i < chars.length; i++) out.add(chars[i - 2] + chars[i - 1] + chars[i])
  }
  return out
}

// A single popular trigram has many independent postings. Stripe by file
// before applying the two-owner rendezvous map so the hot list is divided.
const bucket = (gram) => hash(gram) % ROUTING_BYTES
const slot = (counter, stripe) => (counter ^ stripe) & 63
export function textSlot(gram, id) {
  return slot(bucket(gram), hash(id))
}

export function textScore(coverage, term) {
  if (!coverage) return 0
  // Prefer evidence for more of the term over a saturated common substring.
  let hits = 0,
    rarest = 255
  for (const g of grams(term)) {
    const count = coverage[bucket(g)]
    if (!count) continue
    hits++
    rarest = Math.min(rarest, count)
  }
  return hits ? (hits - 1) * 256 + rarest : 0
}

// Choose one term for the wire. A missing counter may just be stale.
export function chooseTerm(query, coverages) {
  if (goodHash(query)) return ''
  const terms = searchTerms(query).filter((s) => Array.from(s).length >= 3)
  // With just one partial view, a common term can appear to be the only match.
  if (coverages.filter(Boolean).length < 2) coverages = []
  let best = '',
    rank = Infinity
  for (const term of terms) {
    let score = Infinity
    for (const gram of grams(term)) {
      const i = bucket(gram)
      const count = coverages.reduce((n, c) => n + (c?.[i] ?? 0), 0)
      if (count) score = Math.min(score, count)
    }
    if (score < rank || (score === rank && term.length > best.length)) {
      best = term
      rank = score
    }
  }
  return best
}

export function buildTextIndex(direct) {
  const sources = direct instanceof Map ? direct : new Map(direct)
  const postings = new Map()
  const coverage = new Uint8Array(ROUTING_BYTES)
  // Bound extra posting references across the room. Live listings remain
  // searchable even when the optional index runs out of space.
  let remaining = 262144
  build: for (const [provider, p] of sources) {
    if (!p.volunteer || !p.textShards) continue
    for (const book of p.books.values()) {
      const stripe = hash(book.id)
      const entry = { provider, id: book.id }
      for (const gram of grams(searchText(book))) {
        const i = bucket(gram)
        if (p.textShards[slot(i, stripe)] !== '1') continue
        if (coverage[i] < 255) coverage[i]++
        if (!postings.has(gram)) postings.set(gram, [])
        postings.get(gram).push(entry)
        if (--remaining === 0) break build
      }
    }
  }

  for (const list of postings.values())
    if (list.length > 1) list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  function lowerBound(list, id) {
    let lo = 0,
      hi = list.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (list[mid].id < id) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  function page(term, exclude, cursor = '', limit = 20) {
    if (!Number.isSafeInteger(limit) || limit < 1) return { items: [], after: '' }
    const scan = cursor.startsWith('~')
    const lists = []
    for (const gram of grams(term)) {
      const list = postings.get(gram)
      if (list) lists.push(list)
    }
    const items = []
    function add(book) {
      const at = lowerBound(items, book.id)
      if (at > limit || items[at]?.id === book.id) return
      items.splice(at, 0, book)
      if (items.length > limit + 1) items.pop()
    }
    // Postings are hints. Read the current summary and consent, even for a
    // cursor that was issued before a withdrawal or metadata change.
    function match({ provider, id }) {
      if (provider === exclude) return
      const source = sources.get(provider)
      const book = source?.volunteer && source.books.get(id)
      if (book && searchText(book).includes(term)) return book
    }
    function indexed(id) {
      // On the first page all indexed matches already fit in items.
      if (!cursor) return items[lowerBound(items, id)]?.id === id
      for (const list of lists) {
        for (let i = lowerBound(list, id); list[i]?.id === id; i++) {
          if (match(list[i])) return true
        }
      }
      return false
    }

    // A source can assign different grams of the same term to different
    // volunteers. Merge every local stripe, seeking past prior pages.
    if (!scan) {
      // One summary can occur under every gram of a long near miss.
      const checked = lists.length > 1 ? new Set() : null
      for (const list of lists) {
        for (let i = lowerBound(list, cursor); i < list.length; i++) {
          const entry = list[i]
          if (items.length > limit && entry.id >= items[limit].id) break
          if (entry.id === cursor || checked?.has(entry)) continue
          checked?.add(entry)
          const book = match(entry)
          if (book) add(book)
        }
      }
      if (items.length > limit) return { items: items.slice(0, limit), after: items[limit - 1].id }
    }

    // The fallback has its own digest order, including IDs below the last
    // indexed cursor. Never return a digest already covered by the first pass.
    const after = scan ? cursor.slice(1) : ''
    const indexedPage = items.length > 0
    for (const [id, p] of sources) {
      if (id === exclude || !p.volunteer) continue
      for (const book of p.books.values()) {
        if (book.id <= after || (items.length > limit && book.id >= items[limit].id)) continue
        if (!searchText(book).includes(term) || indexed(book.id)) continue
        if (indexedPage) return { items, after: '~' }
        add(book)
      }
    }
    if (items.length > limit)
      return { items: items.slice(0, limit), after: '~' + items[limit - 1].id }
    return { items, after: '' }
  }
  return { coverage, page }
}
