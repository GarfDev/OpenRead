// Native RTC v1. No persistence, file I/O, or content rendering.
export const pieceSize = 262144
const maxSize = 250 * 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })
const badText = /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/
const extension = /\.(epub|pdf|txt|md|fb2|mobi|azw3?|djvu?|cbz|rtf|docx|odt)$/i
const disguised =
  /\.\s*(exe|dll|com|scr|bat|cmd|ps1|js|vbs|msi|lnk|url|app|dmg|pkg|sh|jar|apk|hta|iso|docm|xlsm)\s*\./i

export const isDigest = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)

export async function sha256(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
}

function summary({ id, size, name, title, edition }) {
  if (
    !isDigest(id) ||
    !Number.isInteger(size) ||
    size < 1 ||
    size > maxSize ||
    typeof name !== 'string' ||
    name.trim() !== name ||
    name.startsWith('.') ||
    name.lastIndexOf('.') < 1 ||
    name.lastIndexOf('.') > 180 ||
    !extension.test(name) ||
    /[/:\\]/.test(name) ||
    badText.test(name) ||
    disguised.test(name)
  )
    throw Error('Invalid listing')
  // Project onto known display fields. Metadata never becomes a path.
  const row = { id, size, name }
  const label = (s) => typeof s === 'string' && s.length > 0 && s.length <= 160 && !badText.test(s)
  if (label(title)) row.title = title
  if (edition && typeof edition === 'object') {
    row.edition = {}
    for (const field of ['author', 'originalTitle', 'publisher', 'language', 'isbn'])
      if (label(edition[field])) row.edition[field] = edition[field]
    if (Number.isInteger(edition.year) && edition.year >= 1 && edition.year <= 9999)
      row.edition.year = edition.year
  }
  return row
}

export function parseManifest(value, id) {
  const row = summary(value)
  const { parts } = value
  if (
    row.id !== id ||
    !Array.isArray(parts) ||
    parts.length !== Math.ceil(row.size / pieceSize) ||
    !parts.every(isDigest)
  )
    throw Error('Invalid manifest')
  return { ...row, parts }
}

// One request in flight. Unknown sequences, framing errors and timeouts end this session.
export function createReader(channel, capabilities = {}, disconnect = () => {}) {
  const upp = capabilities.upp === 1
  const textSearch = capabilities.textSearch === 1
  let seq = 0,
    pending,
    closed = false
  const recent = []
  channel.binaryType = 'arraybuffer'
  function close(error = Error('Disconnected')) {
    if (closed) return
    closed = true
    pending?.finish(error)
    channel.close()
    disconnect()
  }
  channel.onerror = channel.onclose = () => close()
  channel.onmessage = ({ data }) => {
    if (
      !pending ||
      !(data instanceof ArrayBuffer) ||
      data.byteLength < 5 ||
      data.byteLength > 16384
    )
      return close(Error('Invalid frame'))
    const header = new DataView(data)
    const flag = header.getUint8(4)
    const payload = new Uint8Array(data, 5)
    if (
      header.getUint32(0) !== seq ||
      flag > 2 ||
      (flag === 0 && !payload.length) ||
      (flag === 2 && (payload.length || pending.used)) ||
      pending.used + payload.length > pending.buffer.length
    )
      return close(Error('Invalid frame'))
    if (flag === 2) return pending.finish(Error('Unavailable'))
    pending.buffer.set(payload, pending.used)
    pending.used += payload.length
    if (flag === 1) pending.finish()
  }

  function request(op, params, limit = 96 * 1024) {
    return new Promise((resolve, reject) => {
      if (closed || channel.readyState !== 'open' || seq === 0xffffffff) throw Error('Disconnected')
      if (pending) throw Error('Request pending')
      const message = JSON.stringify({ op, seq: ++seq, ...params })
      if (new TextEncoder().encode(message).length > 2048) throw Error('Request too large')
      const buffer = new Uint8Array(limit)
      const timer = setTimeout(() => close(Error('Request timeout')), 12000)
      let deferred
      pending = {
        buffer,
        used: 0,
        finish(error) {
          clearTimeout(timer)
          clearTimeout(deferred)
          const used = pending.used
          pending = null
          if (error) reject(error)
          else resolve(buffer.subarray(0, used))
        },
      }
      // Use one sliding window for all operations, including all search variants.
      const kind = op === 'lookup' || op === 'search2' ? 'search' : op
      const limitPerSecond = kind === 'search' ? 6 : kind === 'manifest' ? 8 : 256
      function send() {
        const now = performance.now()
        while (recent.length && recent[0].until <= now) recent.shift()
        const group = limitPerSecond === 256 ? recent : recent.filter((r) => r.kind === kind)
        const wait = recent.length === 256 ? recent[0] : group.length >= limitPerSecond && group[0]
        if (wait) {
          deferred = setTimeout(send, Math.ceil(wait.until - now))
          return
        }
        recent.push({ kind, until: now + 1000 })
        try {
          channel.send(message)
        } catch (error) {
          close(error)
        }
      }
      send()
    })
  }
  async function manifest(id) {
    if (!isDigest(id)) throw Error('Invalid digest')
    return parseManifest(JSON.parse(decoder.decode(await request('manifest', { id }))), id)
  }
  async function readPiece({ id, size, parts }, index) {
    if (!Number.isInteger(index) || index < 0 || index >= parts.length)
      throw Error('Invalid piece index')
    const expected = parts[index]
    const length = Math.min(pieceSize, size - index * pieceSize)
    const part = await request('piece', { id, index }, length)
    if (part.length !== length || (await sha256(part)) !== expected) throw Error('Invalid piece')
    if (closed) throw Error('Disconnected')
    return part
  }
  return {
    upp,
    textSearch,
    close: () => close(),
    async ping() {
      const revision = decoder.decode(await request('ping', {}, 64))
      if (!isDigest(revision)) throw Error('Invalid revision')
      return revision
    },
    async search(query, { legacy = false } = {}) {
      if (typeof query !== 'string' || query.length > 2048) throw Error('Invalid query')
      query = query.trim().toLowerCase()
      const n = [...query].length
      if (n < 3 || n > 192 || /[\x00-\x1f\x7f-\x9f]/.test(query)) throw Error('Invalid query')
      const op = legacy
        ? 'search'
        : upp
          ? 'lookup'
          : textSearch && !isDigest(query)
            ? 'search2'
            : 'search'
      const rows = JSON.parse(decoder.decode(await request(op, { query })))
      if (!Array.isArray(rows) || rows.length > 50) throw Error('Invalid results')
      const books = rows.map(summary)
      if (
        new Set(books.map((b) => b.id)).size !== books.length ||
        (isDigest(query) && books.some((b) => b.id !== query))
      )
        throw Error('Invalid results')
      return books
    },
    manifest,
    async piece(book, index) {
      return readPiece(parseManifest(book, book.id), index)
    },
    async download({ id, size }) {
      const book = await manifest(id)
      if (book.size !== size) throw Error('Size changed')
      const bytes = new Uint8Array(size)
      for (const index of book.parts.keys())
        bytes.set(await readPiece(book, index), index * pieceSize)
      if ((await sha256(bytes)) !== id) throw Error('Invalid file digest')
      if (closed) throw Error('Disconnected')
      return bytes
    },
  }
}
