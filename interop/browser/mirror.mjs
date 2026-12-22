// Local room-v3 example. One signed page, one consented inline TXT, one peer at a time.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { getEventHash, verifyEvent } from 'nostr-tools/pure'
import { run } from './transport.mjs'

const json = JSON.stringify
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const H = (value) =>
  getEventHash({
    kind: 20748,
    pubkey: '0'.repeat(64),
    created_at: 0,
    tags: [],
    content: json(value),
  })
const leaf = ([book, p]) => H(['row', book, p.id, p.sig])
const fresh = (e) =>
  Number.isSafeInteger(e.created_at) &&
  e.created_at <= Date.now() / 1000 + 5 &&
  e.created_at + 60 > Date.now() / 1000
const valid = (e, kind, key) =>
  e.kind === kind && e.pubkey === key && fresh(e) && !e.tags.length && verifyEvent(e)

// This subset accepts one full slot or the exact delta for that slot.
export function reconcile(raw, peer, snapshot, previous) {
  assert(
    snapshot.pageSource &&
      snapshot.volunteer &&
      snapshot.providers === 1 &&
      snapshot.indexPages === 1,
  )
  assert(Array.isArray(raw) && raw.length === 7 && Buffer.byteLength(json(raw)) <= 14336)
  const [cursor, seal, generation, slot, hashes, base, rows] = raw
  const key = snapshot.providerKey
  assert(cursor === 0 && slot === 0 && Number.isSafeInteger(generation) && generation > 0)
  assert(
    Array.isArray(hashes) &&
      hashes.length > 0 &&
      hashes.length <= 5 &&
      new Set(hashes).size === hashes.length,
  )
  assert(valid(seal, 20748, key))
  assert.equal(
    seal.content,
    json(['openread-index-v1', peer, H(['page', generation, slot, hashes])]),
  )
  if (previous) {
    assert.equal(previous.seal.pubkey, key)
    assert(
      generation > previous.generation ||
        (generation === previous.generation && seal.id === previous.seal.id),
    )
  }
  assert(base === '' || (previous && base === previous.seal.id))
  const known = new Map(base ? previous.rows.map((r) => [leaf(r), r]) : [])
  assert(Array.isArray(rows) && rows.length <= hashes.length)
  for (const r of rows) {
    const h = leaf(r)
    assert(hashes.includes(h) && !known.has(h))
    known.set(h, r)
  }
  const next = hashes.map((h) => known.get(h))
  const ids = new Set()
  for (const row of next) {
    assert(row?.length === 2)
    const [book, proof] = row
    assert(snapshot.items.some((item) => json(item) === json(book)))
    assert(/^[0-9a-f]{64}$/.test(book.id) && !ids.has(book.id))
    ids.add(book.id)
    assert(valid(proof, 20747, key))
    const seq = JSON.parse(proof.content)[4]
    assert(Number.isSafeInteger(seq) && seq > 0)
    assert.equal(proof.content, json(['openread-provider-v1', peer, book.id, true, seq]))
  }
  return { seal, generation, hashes, rows: next }
}

function frame(tag, data, r, error) {
  const header = Buffer.alloc(36)
  const meta = r ? Buffer.from(json(error ? { r, e: error } : { r })) : Buffer.alloc(0)
  const format = Buffer.isBuffer(data) ? 2 : typeof data === 'string' ? 0 : 1
  header[0] = 3
  header[1] = format << 4
  header.write(tag, 2)
  header.writeUInt16BE(meta.length, 34)
  const wire = Buffer.concat([header, meta, Buffer.from(format === 1 ? json(data) : data)])
  assert(wire.length <= 16384)
  return wire
}

const catalog = (items) => ({
  items,
  books: [],
  wanted: '',
  largeFiles: true,
  volunteer: true,
  indexPages: 1,
  pageCache: true,
})
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd')
function match(book, q) {
  if (typeof q !== 'string' || q.length < 3 || q.length > 192) return false
  const fields = norm([book.name, book.title, ...Object.values(book.edition ?? {})].join(' '))
  return (
    book.id === q ||
    norm(q)
      .split(/\s+/)
      .every((w) => fields.includes(w))
  )
}

export async function session(url, task) {
  let send, pending, snapshot
  const wait = async (test) => {
    for (let i = 0; i < 200; i++) {
      if (test(snapshot)) return
      await delay(50)
    }
    throw Error('snapshot timeout')
  }
  async function ask(tag, body) {
    assert(!pending)
    const r = randomUUID()
    const reply = Promise.withResolvers()
    pending = { r, ...reply }
    const timer = setTimeout(
      () => reply.reject(Error('timeout ' + tag)),
      tag === 'indexSync' ? 900 : 12000,
    )
    try {
      await send(frame(tag, body, r))
      return await reply.promise
    } finally {
      clearTimeout(timer)
      pending = null
    }
  }
  const api = {
    wait,
    ask,
    get snapshot() {
      return snapshot
    },
    announce: (items) => send(frame('catalog', items)),
  }
  return run(url, {
    async start(peer, write) {
      send = write
      await task(api, peer)
    },
    async receive(buf) {
      assert(buf.length >= 36 && buf.length <= 16384 && buf[0] === 3 && (buf[1] & 15) === 0)
      const tag = buf.toString('utf8', 2, 34).replace(/\0+$/, '')
      const end = 36 + buf.readUInt16BE(34)
      const { r, e } = end === 36 ? {} : JSON.parse(buf.toString('utf8', 36, end))
      const data =
        buf[1] === 32
          ? buf.subarray(end)
          : buf[1] === 16
            ? JSON.parse(buf.toString('utf8', end))
            : buf.toString('utf8', end)
      if (tag === 'catalog') {
        assert(Array.isArray(data.items) && data.items.length <= 50)
        snapshot = data
      } else if (tag === '@_response') {
        if (pending && pending.r === r) e ? pending.reject(Error(e)) : pending.resolve(data)
      } else if (r) {
        const result = tag === '@_ping' ? '' : api.answer?.(tag, data, snapshot)
        await send(
          frame('@_response', result ?? null, r, result === undefined ? 'Unavailable' : undefined),
        )
      }
    },
  })
}

export function volunteer() {
  let page,
    replica,
    serial = 0,
    second,
    answers
  const usable = () => page && fresh(page.seal) && page.rows.every(([, p]) => fresh(p))
  return {
    async sync(room, peer, allowCache) {
      if (allowCache !== true) {
        page = null
        return null
      }
      const response = await room.ask('indexSync', [0, page?.seal.id ?? ''])
      if (!response) {
        page = null
        return null
      }
      page = reconcile(response, peer, room.snapshot, page)
      return {
        seal: page.seal.id,
        generation: page.generation,
        total: page.rows.length,
        changed: response[6].length,
        delta: !!response[5],
      }
    },
    async copy(room, bookId, grant) {
      assert(grant?.redistribute === true && grant.id === bookId && !replica)
      const row = usable() && page.rows.find(([b]) => b.id === bookId)
      assert(row)
      const [book] = row
      const live = () => room.snapshot.items.some((item) => json(item) === json(book))
      assert(
        live() &&
          /^[a-z0-9_-]+\.txt$/i.test(book.name) &&
          Number.isInteger(book.size) &&
          book.size > 0 &&
          book.size <= Math.min(8192, grant.bytes),
      )
      const info = await room.ask('manifest', bookId)
      assert(
        live() &&
          info.id === bookId &&
          info.size === book.size &&
          info.name === book.name &&
          info.parts?.length === 1,
      )
      const bytes = await room.ask('piece', { id: bookId, index: 0 })
      assert(
        Buffer.isBuffer(bytes) &&
          live() &&
          bytes.length === book.size &&
          hash(bytes) === info.parts[0] &&
          hash(bytes) === bookId,
      )
      assert(/^[\x20-\x7e\n]+$/.test(new TextDecoder('utf8', { fatal: true }).decode(bytes)))
      assert(grant.redistribute === true && grant.id === bookId && bytes.length <= grant.bytes)
      replica = { book, bytes, grant }
      return hash(bytes)
    },
    async offer(room, allowServe) {
      const file = () =>
        replica?.grant.redistribute === true &&
        replica.grant.id === replica.book.id &&
        replica.grant.bytes >= replica.book.size
      let left = 32
      room.answer = (tag, req, peer) => {
        if (--left < 0) return
        if (tag === 'indexSync' || tag === 'indexFind') {
          const now = Math.floor(Date.now() / 1000)
          if (second !== now) {
            second = now
            answers = 8
          }
          if (
            answers-- <= 0 ||
            allowServe !== true ||
            !usable() ||
            !peer?.volunteer ||
            peer.indexPages !== 1
          )
            return null
          const sync = tag === 'indexSync'
          if (
            !Array.isArray(req) ||
            req.length !== 2 ||
            req[sync ? 0 : 1] !== 0 ||
            (sync && !peer.pageCache)
          )
            return null
          const base = sync && req[1] === page.seal.id ? page.seal.id : ''
          const rows = base ? [] : page.rows.filter(([b]) => sync || match(b, req[0]))
          if (!base && !rows.length) return null
          if (base) serial++
          return [0, page.seal, page.generation, 0, page.hashes, base, rows]
        }
        if (tag === 'lookup' || tag === 'find')
          return file() && match(replica.book, req.query) ? [replica.book] : []
        if (!file()) return
        const { book, bytes } = replica
        if (tag === 'manifest' && req === book.id) return { ...book, parts: [book.id] }
        if (tag === 'piece' && req.id === book.id && req.index === 0) return bytes
      }
      await room.announce({
        ...catalog(file() ? [replica.book] : []),
        pageServe: allowServe === true,
        upp: 1,
        pieceSlots: 1,
      })
    },
    echoed: () => serial,
    withdraw() {
      replica = null
    },
    clear() {
      page = null
      replica = null
    },
  }
}
export { catalog }
