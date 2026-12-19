import { goodHash, readSummaries, REQUEST_TIMEOUT_MS } from './swarm.js'

export function appendCatalogPage(snapshot, data) {
  const { books, next } = snapshot
  const entries = readSummaries(data.books)
  const id = data.editionRevision ?? data.titleRevision ?? data.revision
  if (!next) {
    snapshot.revision = id
    snapshot.pages = data.pages
  }
  const { revision, pages } = snapshot
  if (
    data.version !== 2 ||
    !goodHash(data.revision) ||
    !goodHash(id) ||
    id !== revision ||
    data.page !== next ||
    !Number.isSafeInteger(pages) ||
    data.pages !== pages ||
    next >= pages ||
    !entries ||
    (pages > 1 && !entries.size)
  )
    throw Error('Invalid catalog stream')
  for (const [key, book] of entries) {
    if (books.has(key)) throw Error('Duplicate listing')
    books.set(key, book)
  }
  snapshot.next++
}

// A stream is one immutable catalog. Validate each page before publishing the new snapshot.
export async function streamCatalog(base, signal, indexRevision, progress = () => {}) {
  const connection = new AbortController()
  let timeout
  const arm = () => {
    clearTimeout(timeout)
    timeout = setTimeout(() => connection.abort(), REQUEST_TIMEOUT_MS)
  }
  arm()
  try {
    const res = await fetch(base + '/v2/catalog-stream', {
      signal: AbortSignal.any([signal, connection.signal]),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
    })
    if (!res.ok || !res.body) throw Error('Catalog unavailable')
    const reader = res.body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true })).getReader()
    const snapshot = { compact: true, books: new Map(), next: 0, indexRevision }
    let pending = ''
    for (;;) {
      arm()
      const { done, value } = await reader.read()
      if (done) break
      const lines = (pending + value).split('\n')
      pending = lines.pop()
      if (pending.length > 98304) throw Error('Oversized page')
      for (const line of lines) {
        if (line.length > 98304) throw Error('Oversized page')
        appendCatalogPage(snapshot, JSON.parse(line))
        const { next, pages } = snapshot
        if (next % 10 === 0) progress(next, pages)
      }
    }
    if (pending || snapshot.next !== snapshot.pages) throw Error('Incomplete catalog')
    return snapshot
  } finally {
    clearTimeout(timeout)
    connection.abort()
  }
}
