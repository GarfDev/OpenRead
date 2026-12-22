import { matchesBook, searchFields } from './library.js'
import { goodHash } from './swarm.js'

const SLOTS = 64
export const ROUTING_BYTES = 1024
export const fullMask = '1'.repeat(SLOTS)
export const validMask = (mask) => typeof mask === 'string' && /^[01]{64}$/.test(mask)

// Hashing only chooses a shard. Postings use the literal trigram or digest.
export function hash(text) {
  let h = 2166136261
  for (const char of text) h = Math.imul(h ^ char.codePointAt(0), 16777619)
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  return (h ^ (h >>> 13)) >>> 0
}
const key = (query) => (goodHash(query) ? query : Array.from(query).slice(0, 3).join(''))
export function covers(mask, query) {
  const bit = hash(key(query)) % (ROUTING_BYTES * 8)
  return !!(mask?.[bit >>> 3] & (1 << (bit & 7)))
}

// Peers opt in before receiving sparse routing counters. Dense or legacy
// masks keep their original wire representation. Empty masks cost one byte.
export function packMask(mask) {
  const packed = [1]
  for (let i = 0; i < ROUTING_BYTES; i++) {
    if (!mask[i]) continue
    if (packed.length + 3 >= ROUTING_BYTES) return mask
    packed.push(i >> 8, i & 255, mask[i])
  }
  return Uint8Array.from(packed)
}

export function unpackMask(bytes, compact) {
  if (!(bytes instanceof Uint8Array)) return
  if (bytes.length === ROUTING_BYTES) return bytes
  if (!compact || bytes[0] !== 1 || bytes.length >= ROUTING_BYTES || bytes.length % 3 !== 1) return
  const mask = new Uint8Array(ROUTING_BYTES)
  let previous = -1
  for (let i = 1; i < bytes.length; i += 3) {
    const index = bytes[i] * 256 + bytes[i + 1]
    if (index <= previous || index >= ROUTING_BYTES || !bytes[i + 2]) return
    mask[index] = bytes[i + 2]
    previous = index
  }
  return mask
}

// Rendezvous hashing moves only the affected copies when a neighbor leaves.
export function assignments(ids, reduced = () => false) {
  const masks = new Map(ids.map((id) => [id, Array(SLOTS).fill('0')]))
  for (let n = 0; n < SLOTS; n++) {
    const ranked = ids.map((id) => {
      // Weighted rendezvous: U² for half capacity, U for normal. Never
      // amplify a self-reported value beyond the default.
      const u = hash(id + ':' + n) / 2 ** 32
      return { id, score: reduced(id) ? u * u : u }
    })
    ranked.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
    for (const { id } of ranked.slice(0, 2)) masks.get(id)[n] = '1'
  }
  return new Map([...masks].map(([id, bits]) => [id, bits.join('')]))
}

export function buildIndex(direct) {
  const postings = new Map()
  const coverage = new Uint8Array(ROUTING_BYTES)
  for (const [provider, peer] of direct) {
    if (!peer.volunteer || !peer.shards) continue
    for (const book of peer.books.values()) {
      const terms = new Set([book.id])
      for (const field of searchFields(book)) {
        if (!field) continue
        const chars = Array.from(field.toLowerCase())
        for (let i = 2; i < chars.length; i++) terms.add(chars[i - 2] + chars[i - 1] + chars[i])
      }
      const entry = { provider, book }
      for (const term of terms) {
        const bit = hash(term) % (ROUTING_BYTES * 8)
        if (peer.shards[bit % SLOTS] !== '1') continue
        coverage[bit >>> 3] |= 1 << (bit & 7)
        if (!postings.has(term)) postings.set(term, [])
        postings.get(term).push(entry)
      }
    }
  }
  return {
    coverage,
    find(query, exclude, limit) {
      const hits = new Map()
      for (const { provider, book } of postings.get(key(query)) ?? []) {
        if (provider === exclude || !matchesBook(book, query)) continue
        hits.set(book.id, book)
        if (hits.size === limit) break
      }
      return [...hits.values()]
    },
  }
}

// A new shard assignment can arrive after the listing. Check only the public
// summaries already in this room, without forwarding the request.
export function findNearby(direct, query, exclude, limit) {
  const hits = new Map()
  const digest = goodHash(query)
  for (const [id, peer] of direct) {
    if (id === exclude || !peer.volunteer) continue
    for (const book of peer.books.values()) {
      if (digest ? book.id === query : matchesBook(book, query)) hits.set(book.id, book)
      if (hits.size === limit) return [...hits.values()]
    }
  }
  return [...hits.values()]
}
