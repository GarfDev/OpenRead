import { matchesBook } from './library.js'

// One pass per query. A host joining during a pass joins the same queue.
// A new snapshot or a lost hit can resume the pass without repeating misses.
export function hostSearch(peers, query, signal, request, recovering = false) {
  const checked = new WeakMap()
  const sent = new WeakMap()
  let running, changed
  async function run() {
    let failed = false,
      limited = false
    do {
      changed = false
      const queue = []
      for (const source of peers.values()) {
        if (!source.rtcHost) continue
        if (recovering) {
          // The scheduler already tried known providers, including corrupt ones.
          if (source.books.has(query)) continue
        } else if (!checked.has(source.books)) {
          let hit = false
          for (const book of source.books.values()) {
            if (matchesBook(book, query)) {
              hit = true
              break
            }
          }
          checked.set(source.books, hit)
        }
        if (checked.get(source.books)) return { failed, limited }
        if (!source.synced && sent.get(source.search) !== source.revision) queue.push(source)
      }
      for (let i = 0; i < queue.length && !signal.aborted && !changed; i += 3) {
        const batch = queue.slice(i, i + 3)
        const results = await Promise.allSettled(
          batch.map(async (source) => {
            sent.set(source.search, source.revision)
            return request(source, signal)
          }),
        )
        if (results.some((r) => r.status === 'rejected')) failed = true
        if (results.some((r) => r.value === 50)) limited = true
        if (results.some((r) => r.value > 0)) break
      }
    } while (changed && !signal.aborted)
    return { failed, limited }
  }
  return () => {
    changed = true
    return (running ??= Promise.resolve()
      .then(run)
      .finally(() => {
        running = null
      }))
  }
}
