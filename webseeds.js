import { CHUNK, goodHash, readCatalog, MAX_CATALOG_BYTES, REQUEST_TIMEOUT_MS } from './swarm.js'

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

async function fetchBytes(url, limit, signal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-cache',
  })
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw Error('Unavailable or oversized host response')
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

export function observeHost(origin, update) {
  const base = hostOrigin(origin) + '/openread/v1'
  const controller = new AbortController()
  const { signal } = controller
  let timer,
    busy = false,
    delay = 3000,
    last
  async function refresh(more = false) {
    if (busy || signal.aborted || !navigator.onLine) return
    busy = true
    clearTimeout(timer)
    try {
      const catalog = await hostBatch(
        (page) =>
          fetchBytes(base + '/catalog' + (page ? '/' + page : ''), MAX_CATALOG_BYTES, signal),
        last,
        more === true && !!last,
      )
      if (
        !signal.aborted &&
        navigator.onLine &&
        (more === true || catalog.revision !== last?.revision)
      ) {
        last = catalog
        update({
          books: catalog.books,
          loadMore: catalog.next < catalog.pages ? () => refresh(true) : null,
          origin,
          request: (id, index, abort) =>
            fetchBytes(
              base + '/pieces/' + id + '/' + index,
              CHUNK,
              AbortSignal.any([signal, abort]),
            ),
        })
      }
      delay = 30000
    } catch {
      if (!signal.aborted) {
        last = undefined
        update(null)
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
      last = undefined
      delay = 3000
      clearTimeout(timer)
      update(null)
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
    update(null)
  }
}
