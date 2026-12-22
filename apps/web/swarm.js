import { screen } from './screen.js'
import { classification } from './library.js'
export const CHUNK = 256 * 1024
export const MAX_BOOKS = 50
export const MAX_CATALOG_BYTES = 4 * 1024 * 1024
export const REQUEST_TIMEOUT_MS = 12000
const MAX_IN_FLIGHT = 4
// Never persist identities. Prefer a live channel that contributed verified
// bytes only when rarity, load and coverage are tied.
const proven = new WeakSet()
export const MAX_FILE_BYTES = 250 * 1024 * 1024
export const LEGACY_FILE_BYTES = 20 * 1024 * 1024
export async function sha(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
}
export const goodHash = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
export const formats = [
  'EPUB',
  'PDF',
  'TXT',
  'MD',
  'FB2',
  'MOBI',
  'AZW',
  'AZW3',
  'DJVU',
  'DJV',
  'CBZ',
  'RTF',
  'DOCX',
  'ODT',
]
export const type = (name) => name.split('.').pop().toUpperCase()
export const goodFile = (f) =>
  typeof f?.name === 'string' &&
  /^[^/\\\x00-\x1f\u202a-\u202e\u2066-\u2069]{1,180}\.[a-z0-9]{2,5}$/i.test(f.name) &&
  !/^[.\s]|[:\u007f-\u009f\u061c\u200b-\u200f\ufeff]|\.\s*(?:exe|dll|com|scr|bat|cmd|ps1|js|vbs|msi|lnk|url|app|dmg|pkg|sh|jar|apk|hta|iso|docm|xlsm)\s*\./i.test(
    f.name,
  ) &&
  formats.includes(type(f.name)) &&
  Number.isSafeInteger(f.size) &&
  f.size > 0 &&
  f.size <= MAX_FILE_BYTES
export function valid(b) {
  return (
    goodFile(b) &&
    goodHash(b.id) &&
    Array.isArray(b.parts) &&
    b.parts.length === Math.ceil(b.size / CHUNK) &&
    b.parts.every(goodHash)
  )
}
export async function inspectFile(file) {
  if (!goodFile(file)) throw Error('Unsupported file')
  const bytes = await screen(file.name, new Uint8Array(await file.arrayBuffer()))
  const parts = []
  for (let i = 0; i < bytes.length; i += CHUNK) parts.push(await sha(bytes.subarray(i, i + CHUNK)))
  const book = { name: file.name, id: await sha(bytes), size: file.size, parts }
  return { book, bytes }
}
export async function bookMeta(file) {
  return (await inspectFile(file)).book
}
export function sameContent(a, b) {
  return (
    !!a &&
    !!b &&
    a.id === b.id &&
    a.size === b.size &&
    Array.isArray(a.parts) &&
    Array.isArray(b.parts) &&
    a.parts.length === b.parts.length &&
    a.parts.every((hash, i) => hash === b.parts[i])
  )
}
// A listing advertises a source, never the hashes used to verify a transfer.
export function sameListing(a, b) {
  return (
    !!a && !!b && a.id === b.id && a.size === b.size && (!a.parts || !b.parts || sameContent(a, b))
  )
}
export function summary(book) {
  const { name, id, size } = book
  return { name, id, size, ...classification(book) }
}
export function readSummaries(items) {
  if (!Array.isArray(items) || items.length > MAX_BOOKS) return null
  const books = new Map()
  for (const b of items) {
    if (!goodFile(b) || !goodHash(b.id) || books.has(b.id)) return null
    books.set(b.id, summary(b))
  }
  return books
}
export async function resolveManifest(book, sources, signal, previous) {
  if (valid(book)) return book
  for (const [key, source] of sources) {
    if (previous?.has(key) && previous.get(key) === source.request) continue
    const item = source.books.get(book.id)
    if (!sameListing(book, item)) continue
    signal.throwIfAborted()
    let full = item
    try {
      if (!item.parts) full = await source.manifest(book.id, signal)
    } catch {
      signal.throwIfAborted()
      continue
    }
    signal.throwIfAborted()
    if (
      valid(full) &&
      sameListing(book, full) &&
      sameListing(full, sources.get(key)?.books.get(book.id))
    )
      return { ...book, parts: full.parts }
  }
  throw Error('Manifest unavailable')
}
export function availability(mask, n) {
  return typeof mask === 'string' && mask.length === n && /^[01]+$/.test(mask)
}
export function publicBook(b) {
  const { name, id, size, parts } = b
  return { name, id, size, parts, ...classification(b) }
}
// Older clients reject a full snapshot if any entry has an unknown extension.
export function snapshot(items, wanted) {
  const legacy = (b) => ['EPUB', 'PDF', 'TXT'].includes(type(b.name))
  return {
    books: items.filter(legacy),
    extra: items.filter((b) => !legacy(b)),
    wanted,
    largeFiles: true,
  }
}
export function readCatalog(state) {
  if (
    !Array.isArray(state?.books) ||
    !Array.isArray(state.extra ?? []) ||
    state.books.length + (state.extra?.length ?? 0) > MAX_BOOKS
  )
    return null
  state = {
    books: state.books.concat(state.extra ?? []),
    wanted: state.wanted,
    partial: state.partial ?? state.extraPartial,
  }
  // Ignore retired formats without hiding supported books from an older peer.
  const retired = (b) => typeof b?.name === 'string' && /\.(cbr|kfx)$/i.test(b.name)
  state.books = state.books.filter((b) => !retired(b))
  if (retired(state.partial?.book)) state.partial = null
  if (!state.books.every(valid)) return null
  const books = new Map(state.books.map((b) => [b.id, publicBook(b)]))
  if (books.size !== state.books.length) return null
  const wanted = goodHash(state.wanted) ? state.wanted : ''
  let partial = null
  if (state.partial) {
    const { book, have } = state.partial
    if (
      !valid(book) ||
      book.id !== wanted ||
      books.has(book.id) ||
      !availability(have, book.parts.length)
    )
      return null
    partial = { book: publicBook(book), have }
  }
  return { books, wanted, partial }
}

// Snapshot availability for one pinned manifest. A peer cannot change the
// expected piece hashes after the person starts downloading.
export function providers(peers, book) {
  const result = new Map()
  for (const [id, p] of peers) {
    const full = p.books.get(book.id)
    if (sameListing(book, full) && (full.parts || p.manifest))
      result.set(id, '1'.repeat(book.parts.length))
    else if (p.partial && sameContent(book, p.partial.book)) result.set(id, p.partial.have)
  }
  return result
}

export function pieceSlots(offer) {
  const n = offer?.pieceSlots
  return offer?.upp === 1 && Number.isInteger(n) && n >= 1 && n <= MAX_IN_FLIGHT ? n : undefined
}

// Choose a scarce piece first. Random ties keep simultaneous arrivals from
// asking for identical prefixes. Prefer peers with a lower fraction of their slots occupied.
export function pickPiece(
  masks,
  done,
  pending,
  bad,
  random = Math.random,
  preferred = () => false,
  peers,
) {
  const load = new Map()
  for (const pid of pending.values()) load.set(pid, (load.get(pid) || 0) + 1)
  const capacity = (pid) => peers?.get(pid)?.pieceSlots ?? MAX_IN_FLIGHT
  const occupied = (pid) => (load.get(pid) || 0) / capacity(pid)
  let best = null,
    ties = 0
  for (let i = 0; i < done.length; i++) {
    if (done[i] || pending.has(i)) continue
    const choices = []
    for (const [pid, mask] of masks)
      if (mask[i] === '1' && !bad.has(pid) && occupied(pid) < 1) choices.push(pid)
    if (!choices.length || choices.length > (best?.rarity ?? Infinity)) continue
    if (!best || choices.length < best.rarity) ties = 0
    if (random() * ++ties >= 1) continue
    choices.sort(
      (a, b) =>
        occupied(a) - occupied(b) ||
        Number(masks.get(b).includes('0')) - Number(masks.get(a).includes('0')) ||
        Number(preferred(b)) - Number(preferred(a)),
    )
    best = { index: i, pid: choices[0], rarity: choices.length }
  }
  return best
}

export function makeTransfer(book, share) {
  return {
    book,
    id: book.id,
    share,
    controller: new AbortController(),
    bytes: new Uint8Array(book.size),
    done: new Uint8Array(book.parts.length),
  }
}
// Network and checkpoint bytes cross the same boundary before becoming available.
export async function acceptPiece(job, index, data) {
  const offset = index * CHUNK
  if (
    !Number.isInteger(index) ||
    index < 0 ||
    index >= job.done.length ||
    !(data instanceof Uint8Array) ||
    data.length !== Math.min(CHUNK, job.book.size - offset) ||
    (await sha(data)) !== job.book.parts[index]
  )
    return false
  job.controller.signal.throwIfAborted()
  job.bytes.set(data, offset)
  job.done[index] = 1
  return true
}

// A suspended tab can miss any wall-clock deadline. Wait for new availability,
// cancellation, or a temporary request failure's retry time.
function waitForSource(job, ms) {
  return new Promise((resolve) => {
    const signal = job.controller.signal
    const wake = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', wake)
      job.wake = null
      resolve()
    }
    const timer = Number.isFinite(ms) ? setTimeout(wake, ms) : null
    job.wake = wake
    signal.addEventListener('abort', wake, { once: true })
  })
}

export class IntegrityError extends Error {}
export class MissingPiecesError extends Error {}

export async function receive(
  job,
  {
    peers,
    request = (pid, index, signal) => peers.get(pid).request(job.id, index, signal),
    progress,
    waiting,
    retryMs = 5000,
    conserving = () => false,
  },
) {
  const { book, bytes, done, controller } = job
  const { signal } = controller
  let repairs = 0
  const pending = new Map(),
    bad = new Set(),
    retryAt = new Map(),
    used = new Set()
  let count = done.reduce((sum, v) => sum + v, 0),
    complete = false
  const contributors = new Set()
  const preferred = (pid) => proven.has(peers.get(pid)?.request)
  async function fetchPiece({ index, pid }) {
    const route = peers.get(pid)
    const generation = repairs
    try {
      let data
      try {
        data = await request(pid, index, signal)
      } catch {
        signal.throwIfAborted()
        if (!route?.retryPiece || generation === repairs) retryAt.set(pid, Date.now() + retryMs)
        return
      }
      if (!(await acceptPiece(job, index, data))) {
        // A ticket route may switch leaves. Do not permanently blacklist
        // every subsequent introduction after one corrupt reply.
        // Up to four reads can return from a single failed ticket. Only
        // its first failure may retire it or charge a replacement.
        if (route?.retryPiece && generation !== repairs) return
        if (route?.retryPiece && repairs < 2) {
          repairs++
          route.retryPiece()
          if (waiting) retryAt.set(pid, Date.now() + 350)
        } else bad.add(pid)
        return
      }
    } finally {
      pending.delete(index)
    }
    if (typeof route?.request === 'function' && !route.retryPiece) contributors.add(route.request)
    used.add(pid)
    // A checkpoint holds its request slot until the write settles.
    await progress(++count, used.size, index)
  }
  const active = new Set()
  try {
    while (count < done.length) {
      signal.throwIfAborted()
      const masks = providers(peers, book)
      const now = Date.now()
      let next = Infinity
      for (const [pid, until] of retryAt) {
        if (until <= now || !masks.has(pid)) retryAt.delete(pid)
        else {
          masks.delete(pid)
          next = Math.min(next, until - now)
        }
      }
      while (active.size < (conserving() ? 2 : MAX_IN_FLIGHT)) {
        const choice = pickPiece(masks, done, pending, bad, Math.random, preferred, peers)
        if (!choice) break
        pending.set(choice.index, choice.pid)
        const promise = fetchPiece(choice).finally(() => active.delete(promise))
        active.add(promise)
      }
      if (active.size) await Promise.race(active)
      else {
        if (!waiting) throw new MissingPiecesError('No source for remaining pieces')
        waiting(count)
        await waitForSource(job, next)
      }
    }
    await Promise.all(active)
    if ((await sha(bytes)) !== book.id) throw new IntegrityError('SHA-256 mismatch')
    job.bytes = await screen(book.name, bytes)
    signal.throwIfAborted()
    for (const request of contributors) proven.add(request)
    complete = true
    return { count, sources: used.size }
  } finally {
    if (!complete) {
      controller.abort()
      await Promise.allSettled(active)
    }
  }
}
