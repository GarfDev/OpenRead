import { CHUNK, readCatalog, MAX_CATALOG_BYTES, REQUEST_TIMEOUT_MS } from './swarm.js'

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
  const bytes = new Uint8Array(limit)
  let offset = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return bytes.subarray(0, offset)
    if (offset + value.length > limit) {
      await reader.cancel()
      throw Error('Host response exceeded its limit')
    }
    bytes.set(value, offset)
    offset += value.length
  }
}

export function observeHost(origin, update) {
  const base = hostOrigin(origin) + '/openread/v1'
  const controller = new AbortController()
  const { signal } = controller
  let timer,
    busy = false,
    delay = 3000,
    last
  async function refresh() {
    if (busy || signal.aborted || !navigator.onLine) return
    busy = true
    clearTimeout(timer)
    try {
      const raw = new TextDecoder().decode(
        await fetchBytes(base + '/catalog', MAX_CATALOG_BYTES, signal),
      )
      if (!signal.aborted && navigator.onLine && raw !== last) {
        const data = JSON.parse(raw)
        const catalog = readCatalog({ books: data?.books, wanted: '' })
        if (data?.version !== 1 || !catalog) throw Error('Invalid host catalog')
        last = raw
        update({
          ...catalog,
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
