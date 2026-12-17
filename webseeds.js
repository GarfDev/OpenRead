import {
  CHUNK,
  goodHash,
  readSummaries,
  readCatalog,
  MAX_CATALOG_BYTES,
  REQUEST_TIMEOUT_MS,
} from './swarm.js'

// Only the current site and addresses entered by the user are trusted as
// network destinations. Peer announcements never supply URLs.
export function hostOrigin(value) {
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw Error('Expected an HTTPS origin or HTTP loopback')
  }
  return url.origin
}

export function parseHosts(text) {
  const origins = new Set(text.split(/\s+/).filter(Boolean).map(hostOrigin))
  if (origins.size > 5) throw Error('Too many hosts')
  return [...origins]
}

async function fetchBytes(url, limit, signal, body) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: body ? 'no-store' : 'no-cache',
    method: body ? 'POST' : 'GET',
    body,
  })
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw Object.assign(Error('Unavailable or oversized host response'), {
      status: response.status,
    })
  }
  const reader = response.body.getReader()
  const chunks = []
  let offset = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      if (chunks.length === 1) return chunks[0]
      const bytes = new Uint8Array(offset)
      let cursor = 0
      for (const chunk of chunks) {
        bytes.set(chunk, cursor)
        cursor += chunk.length
      }
      return bytes
    }
    if (offset + value.length > limit) {
      await reader.cancel()
      throw Error('Host response exceeded its limit')
    }
    chunks.push(value)
    offset += value.length
  }
}

// Bound automatic work even if an untrusted server claims an endless catalog.
// Only locally generated page numbers can extend the configured host URL.
const PAGES_PER_BATCH = 10
const BATCH_BYTES = 8 * 1024 * 1024

export async function hostBatch(load, previous, more = false) {
  const books = new Map(more ? previous.books : [])
  let page = more ? previous.next : 0
  let revision = more ? previous.revision : null
  let pages = more ? previous.pages : 1
  let size = 0
  for (let i = 0; i < PAGES_PER_BATCH && page < pages && size < BATCH_BYTES; i++, page++) {
    const bytes = await load(page)
    size += bytes.length
    const raw = new TextDecoder().decode(bytes)
    const data = JSON.parse(raw)
    const result = readCatalog({ books: data?.books, wanted: '' })
    if (data?.version !== 1 || !result) throw Error('Invalid host catalog')
    if (page === 0) {
      if (data.page === undefined && data.pages === undefined && data.revision === undefined) {
        return { books: result.books, revision: raw, pages: 1, next: 1 }
      }
      pages = data.pages
      revision = data.revision
      if (!Number.isSafeInteger(pages) || pages < 1 || !goodHash(revision))
        throw Error('Invalid host revision')
    }
    if (
      data.page !== page ||
      data.pages !== pages ||
      data.revision !== revision ||
      (pages > 1 && !result.books.size)
    )
      throw Error('Host catalog changed')
    if (page === 0 && previous?.revision === revision) return previous
    for (const [id, book] of result.books) {
      if (books.has(id)) throw Error('Duplicate host entry')
      books.set(id, book)
    }
  }
  return { books, revision, next: page, pages }
}

const SUMMARY_BYTES = 96 * 1024
function decode(bytes) {
  return JSON.parse(new TextDecoder().decode(bytes))
}
function listings(data) {
  const books = readSummaries(data?.books)
  if (data?.version !== 2 || !goodHash(data.revision) || !books) throw Error('Invalid listings')
  return books
}

async function nextCatalog(base, signal, last, more) {
  const page = more ? last.next : 0
  const path = '/catalog' + (page ? '/' + page : '')
  let bytes
  try {
    if (!more || last.compact) bytes = await fetchBytes(base + '/v2' + path, SUMMARY_BYTES, signal)
  } catch (e) {
    if (more || ![404, 405].includes(e.status)) throw e
  }
  if (!bytes)
    return hostBatch(
      (page) =>
        fetchBytes(base + '/v1/catalog' + (page ? '/' + page : ''), MAX_CATALOG_BYTES, signal),
      last?.compact ? undefined : last,
      more,
    )
  const data = decode(bytes)
  const books = listings(data)
  const { revision, pages } = data
  if (
    data.page !== page ||
    !Number.isSafeInteger(pages) ||
    pages <= page ||
    (pages > 1 && !books.size)
  )
    throw Error('Invalid catalog page')
  if (!more && last?.compact && last.revision === revision) return last
  if (more) {
    if (last.revision !== revision || last.pages !== pages) throw Error('Catalog changed')
    for (const [id, book] of books) {
      if (last.books.has(id)) throw Error('Duplicate listing')
      last.books.set(id, book)
    }
    last.next++
    return last
  }
  return { compact: true, books, revision, pages, next: 1 }
}

export function observeHost(origin, update) {
  const base = hostOrigin(origin) + '/openread'
  const controller = new AbortController()
  const { signal } = controller
  const cache = new Map()
  let timer,
    busy = false,
    delay = 3000,
    last,
    hits
  const combined = (abort) => AbortSignal.any([signal, abort])
  async function lookup(query, abort) {
    const snapshot = last
    const response = decode(
      await fetchBytes(base + '/v2/search', SUMMARY_BYTES, combined(abort), query),
    )
    abort.throwIfAborted()
    signal.throwIfAborted()
    if (!last || last !== snapshot || response.revision !== last.revision)
      throw Error('Catalog changed')
    return listings(response)
  }
  async function search(query, abort) {
    let matches = cache.get(query)
    if (query && !matches) {
      matches = await lookup(query, abort)
      if (abort.aborted || signal.aborted) return
      if (cache.size >= 12) cache.delete(cache.keys().next().value)
      cache.set(query, matches)
    }
    if (hits !== matches) {
      hits = matches
      publish()
    }
    return matches?.size
  }
  function publish() {
    const books = new Map(last.books)
    for (const [id, book] of hits ?? []) if (!books.has(id)) books.set(id, book)
    update({
      books,
      origin,
      revision: last.revision,
      loadMore: last.next < last.pages ? () => refresh(true) : null,
      search: last.compact ? search : null,
      lookup: last.compact ? lookup : null,
      manifest: last.compact
        ? async (id, abort) =>
            decode(await fetchBytes(base + '/v2/manifest/' + id, SUMMARY_BYTES, combined(abort)))
        : null,
      request: (id, index, abort) =>
        fetchBytes(base + '/v1/pieces/' + id + '/' + index, CHUNK, combined(abort)),
    })
  }
  function reset() {
    last = hits = undefined
    cache.clear()
    update(null)
  }
  async function refresh(more = false) {
    if (busy || signal.aborted || !navigator.onLine) return
    busy = true
    clearTimeout(timer)
    try {
      const catalog = await nextCatalog(base, signal, last, more === true && !!last)
      if (!signal.aborted && navigator.onLine && (more === true || catalog !== last)) {
        if (catalog !== last) {
          hits = undefined
          cache.clear()
        }
        last = catalog
        publish()
      }
      delay = 30000
    } catch {
      if (!signal.aborted) {
        reset()
        delay = Math.min(30000, delay * 2)
      }
    } finally {
      busy = false
      if (!signal.aborted) timer = setTimeout(refresh, delay)
    }
  }
  window.addEventListener('online', refresh, { signal })
  window.addEventListener(
    'offline',
    () => {
      delay = 3000
      clearTimeout(timer)
      reset()
    },
    { signal },
  )
  window.addEventListener('pageshow', refresh, { signal })
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!document.hidden) refresh()
    },
    { signal },
  )
  refresh()
  return () => {
    clearTimeout(timer)
    controller.abort()
    reset()
  }
}
