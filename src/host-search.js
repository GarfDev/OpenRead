import { matchesBook } from './library.js'

// One bit for each UTF-8 trigram, sliding by Unicode code point as in Rust.
export function routingBits(query) {
  const points = Array.from(query.toLowerCase())
  const encoder = new TextEncoder()
  const bits = []
  for (let i = 2; i < points.length; i++) {
    let hash = 2166136261
    for (const byte of encoder.encode(points.slice(i - 2, i + 1).join('')))
      hash = Math.imul(hash ^ byte, 16777619)
    bits.push(hash & 8191)
  }
  return bits
}

// One pass per query. A host joining during a pass joins the same queue.
// A new snapshot or a lost hit can resume the pass without repeating misses.
export function hostSearch(peers, query, signal, request, recovering = false) {
  const digest = /^[0-9a-f]{64}$/.test(query)
  const bits = recovering || digest ? [] : routingBits(query)
  const checked = new WeakMap()
  const sent = new WeakMap()
  function matches(books, skip) {
    if (digest) return books.has(query) && !skip?.has(query)
    const result = checked.get(books)
    if (result?.size === books.size && result.skip === skip) return result.hit
    let hit = false
    for (const book of books.values()) {
      if (!skip?.has(book.id) && matchesBook(book, query)) {
        hit = true
        break
      }
    }
    checked.set(books, { size: books.size, hit, skip })
    return hit
  }
  const hit = (source) => !recovering && source.rtcHost && matches(source.books)
  let running, changed
  const eligible = (source) =>
    source.rtcHost &&
    !source.synced &&
    source.search &&
    (!sent.has(source.search) || sent.get(source.search) !== source.revision)
  async function run(more) {
    let failed = false,
      limited = false
    do {
      changed = false
      const queues = [[], [], []]
      for (const [id, source] of peers) {
        if (!source.rtcHost) continue
        if (!more && hit(source)) return { failed, limited }
        if (recovering && source.books.has(query)) continue
        if (!eligible(source)) continue
        const item = { id, search: source.search, revision: source.revision }
        const mask = source.routing
        if (!bits.length || mask?.length !== 1024) queues[1].push(item)
        else if (bits.every((bit) => mask[bit >>> 3] & (1 << (bit & 7)))) queues[0].push(item)
        else queues[2].push(item)
      }
      groups: for (const queue of queues)
        for (let i = 0; i < queue.length && !signal.aborted; i += 3) {
          // Let the current pass finish before a busy host can rejoin under a new revision.
          if (!more && changed && [...peers.values()].some(hit)) return { failed, limited }
          const batch = queue.slice(i, i + 3)
          const results = await Promise.allSettled(
            batch.map(async ({ id, search, revision }) => {
              const source = peers.get(id)
              if (
                source?.search !== search ||
                source.revision !== revision ||
                source.synced ||
                (recovering && source.books.has(query))
              )
                return
              sent.set(search, revision)
              const count = await request(source, signal)
              const current = peers.get(id)
              if (current?.search === search && current.revision === revision) return count
            }),
          )
          if (results.some((r) => r.status === 'rejected')) failed = true
          if (results.some((r) => r.value === 50)) limited = true
          if (results.some((r) => r.value > 0)) {
            more = false
            break groups
          }
        }
    } while (changed && !signal.aborted)
    return { failed, limited }
  }
  function resume(more = false) {
    changed = true
    return (running ??= Promise.resolve()
      .then(() => run(more))
      .finally(() => {
        running = null
      }))
  }
  // Search more can outlive this pass while a new channel negotiates.
  // Re-announcing the same provider should not end that search.
  const previous = new Map()
  resume.advance = () => {
    previous.clear()
    for (const [id, { books }] of peers) {
      if (!matches(books)) continue
      const known = new Set()
      if (digest) known.add(query)
      else for (const book of books.values()) if (matchesBook(book, query)) known.add(book.id)
      previous.set(id, known)
    }
  }
  resume.needsPeers = () => {
    if (signal.aborted) return false
    for (const [id, { books }] of peers) if (matches(books, previous.get(id))) return false
    return true
  }
  resume.hasMore = () => !signal.aborted && [...peers.values()].some(eligible)
  return resume
}
