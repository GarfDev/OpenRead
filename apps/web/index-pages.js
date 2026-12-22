import { getEventHash, verifyEvent } from 'nostr-tools/pure'
import { matchesBook } from './library.js'
import { readProvider } from './provider-records.js'
import { goodFile, goodHash, MAX_BOOKS, summary } from './swarm.js'

const WIDTH = 5
const SLOTS = Math.ceil(MAX_BOOKS / WIDTH)
const CAPACITY = 32
const MAX_REPLY = 14 * 1024
const validPeer = (id) => typeof id === 'string' && /^[A-Za-z0-9]{20}$/.test(id)
const version = (peer) => peer?.indexPages === 1
const source = (peer) => version(peer) && peer.pageSource === true && goodHash(peer.providerKey)
const serves = (peer) => version(peer) && peer.pageServe === true
const mirror = (peer) => serves(peer) && peer.pageCache === true
const tuple = (value, length) => Array.isArray(value) && value.length === length
const cursor = (n) => Number.isInteger(n) && n >= 0 && n < CAPACITY + SLOTS
const queryOK = (q) =>
  typeof q === 'string' &&
  q.length <= 384 &&
  Array.from(q.trim()).length >= 3 &&
  Array.from(q).length <= 192 &&
  !/[\p{Cc}\p{Bidi_Control}]/u.test(q)
const size = (data) => new TextEncoder().encode(JSON.stringify(data)).length

// Domain-separated NIP-01 SHA-256 commitments. A selective response can leave
// unrelated rows out without giving the answering peer authority to edit them.
const hash = (content) =>
  getEventHash({
    kind: 20748,
    created_at: 0,
    pubkey: '0'.repeat(64),
    tags: [],
    content: JSON.stringify(content),
  })
const leaf = ([book, event]) => hash(['row', book, event.id, event.sig])
const root = (generation, slot, hashes) => hash(['page', generation, slot, hashes])
const scope = (page) => page.seal.pubkey + '/' + page.slot
const active = (seal) =>
  (seal.created_at + 60) * 1000 > Date.now() && seal.created_at * 1000 <= Date.now() + 5000

function issuer(seal, generation, slot, hashes) {
  if (
    !seal ||
    Object.keys(seal).length !== 7 ||
    seal.kind !== 20748 ||
    !goodHash(seal.pubkey) ||
    !goodHash(seal.id) ||
    typeof seal.sig !== 'string' ||
    !/^[a-f0-9]{128}$/.test(seal.sig) ||
    !Number.isSafeInteger(seal.created_at) ||
    !active(seal) ||
    !tuple(seal.tags, 0) ||
    typeof seal.content !== 'string' ||
    seal.content.length > 120
  )
    return
  const [, id] = JSON.parse(seal.content)
  if (
    !validPeer(id) ||
    seal.content !== JSON.stringify(['openread-index-v1', id, root(generation, slot, hashes)])
  )
    return
  // Never trust nostr-tools' cached verification symbol on the input.
  const { kind, created_at, tags, content, pubkey, sig } = seal
  if (verifyEvent({ id: seal.id, kind, created_at, tags, content, pubkey, sig })) return id
}

export function createIndexPages({
  session,
  direct,
  snapshot,
  self,
  settings,
  proof,
  signPage,
  permits,
  changed: notify = () => {},
  conserving = () => false,
}) {
  const sync = session.makeAction('indexSync', { kind: 'request' })
  const find = session.makeAction('indexFind', { kind: 'request' })
  const shutdown = new AbortController()
  const own = new Map(),
    cache = new Map(),
    floors = new Map(),
    peers = new Map(),
    pulling = new Map()
  let serial = 0,
    timer,
    wake,
    activeLookup
  let second, room
  const closed = () => shutdown.signal.aborted
  const can = (right) => !closed() && settings()?.[right] === true
  function budget(id, kind, cost = 1) {
    const now = Math.floor(performance.now() / 1000)
    if (now !== second) {
      second = now
      peers.clear()
      room = conserving()
        ? { frames: 24, answers: 16, probes: 9, checks: 32, seals: 10 }
        : { frames: 48, answers: 32, probes: 18, checks: 64, seals: 12 }
    }
    const peer = peers.get(id) ?? { frames: 12, answers: 8, probes: 6, checks: 24, seals: 12 }
    if (room[kind] < cost || peer[kind] < cost) return false
    room[kind] -= cost
    peer[kind] -= cost
    peers.set(id, peer)
    return true
  }
  const allowed = ({ row, record }) => record.expires > Date.now() && permits(row[1], record)
  function eligible(page, advancing = false) {
    if (!active(page.seal) || page.id === self()) return false
    const current = direct.get(page.id)
    if (current && (!source(current) || current.providerKey !== page.seal.pubkey)) return false
    const floor = floors.get(scope(page))
    return (
      (advancing || !floor || floor.id === page.seal.id) &&
      page.entries.every((e) => allowed(e) && (!current || current.books?.has(e.record.digest)))
    )
  }

  function listed(current, { row }) {
    const book = current.books?.get(row[0].id)
    return book && JSON.stringify(summary(book)) === JSON.stringify(row[0])
  }
  function matchesCatalog(page) {
    const current = direct.get(page.id)
    return !current || page.entries.every((entry) => listed(current, entry))
  }
  function reconcile(peerId) {
    for (const [key, page] of cache) {
      if (peerId && page.id !== peerId) continue
      const current = direct.get(page.id)
      if (current?.providerKey === page.seal.pubkey && !matchesCatalog(page)) {
        // A deletion delta contains no replacement rows. Keep the old seal
        // and only unchanged listings privately until the new seal arrives.
        page.entries = page.entries.filter((entry) => listed(current, entry) && allowed(entry))
        page.baseOnly = true
        const floor = floors.get(key)
        if (floor?.id === page.seal.id) floor.retired = true
      }
      if (!can('cache') || !eligible(page)) cache.delete(key)
    }
  }
  function prune() {
    for (const [key, item] of floors) if (item.until <= Date.now()) floors.delete(key)
    reconcile()
    while (cache.size > capacity()) cache.delete(cache.keys().next().value)
    if (!can('publish')) own.clear()
    for (const [id, ctrl] of pulling) if (!can('cache') || !supplier(direct.get(id))) ctrl.abort()
  }

  // Lazy signing: repeated readers reuse the same seal until the actual
  // snapshot or a signed proof changes. Do not sign on behalf of a mirror.
  function local() {
    const id = self()
    if (!can('publish') || !validPeer(id)) return []
    // The publisher coalesces announcements. Recheck the live selection even
    // during that gap so an old name or withdrawn file cannot be served.
    const { books, extra = [] } = snapshot()
    const rows = []
    for (const item of [...books, ...extra].slice(0, MAX_BOOKS)) {
      const event = proof(item.id)
      if (event) rows.push([summary(item), event])
    }
    rows.sort(([a], [b]) => (a.id < b.id ? -1 : 1))
    for (let slot = 0; slot < SLOTS; slot++) {
      const group = rows.slice(slot * WIDTH, (slot + 1) * WIDTH)
      const prev = own.get(slot)
      const hashes = group.map(leaf)
      if (prev && prev.id === id && prev.hashes.join() === hashes.join() && active(prev.seal))
        continue
      own.delete(slot)
      if (!group.length) continue
      if (!budget(id, 'seals')) continue
      const entries = group.map((row) => ({ row, record: readProvider(row[1]) }))
      if (
        !entries.every(
          (e) =>
            e.record?.available &&
            e.record.peerId === id &&
            e.record.digest === e.row[0].id &&
            allowed(e),
        )
      )
        continue
      const generation = ++serial
      const seal = signPage(root(generation, slot, hashes))
      if (!seal || !entries.every((e) => e.record.key === seal.pubkey)) continue
      own.set(slot, {
        id,
        seal,
        generation,
        slot,
        hashes,
        entries,
        previous: prev?.seal.id,
        old: prev?.hashes,
      })
    }
    return [...own.values()]
      .sort((a, b) => a.slot - b.slot)
      .filter((p) => p.id === id && active(p.seal) && p.entries.every((e) => allowed(e)))
  }

  function receive(action, limit) {
    action.onReceive(
      ({ kind, byteLength, peerId }) =>
        !closed() &&
        (kind === 'request'
          ? byteLength <= limit && version(direct.get(peerId)) && budget(peerId, 'frames')
          : byteLength <= MAX_REPLY),
    )
  }
  receive(find, 1024)
  receive(sync, 96)

  function answer(id, offset, query, base) {
    const peer = direct.get(id)
    if (!version(peer) || !cursor(offset) || !budget(id, 'answers')) return null
    if (
      query
        ? !can('serve') || !queryOK(query)
        : peer.pageCache !== true || !(base === '' || goodHash(base))
    )
      return null
    prune()
    const pages = local()
    if (can('serve')) for (const p of cache.values()) if (!p.baseOnly && p.id !== id) pages.push(p)
    for (let i = offset; i < pages.length; i++) {
      const p = pages[i]
      const delta = base && (base === p.previous || base === p.seal.id) ? base : ''
      const rows = p.entries
        .filter(({ row }) =>
          query
            ? matchesBook(row[0], query)
            : !delta || (delta !== p.seal.id && !p.old.includes(leaf(row))),
        )
        .map((e) => e.row)
      if (query && !rows.length) continue
      const next = i + 1 < pages.length ? i + 1 : 0
      const result = [next, p.seal, p.generation, p.slot, p.hashes, delta, rows]
      return size(result) <= MAX_REPLY ? result : null
    }
    return null
  }
  find.onRequest(async (req, { peerId }) =>
    tuple(req, 2) && queryOK(req[0]) ? answer(peerId, req[1], req[0], '') : null,
  )
  sync.onRequest(async (req, { peerId }) =>
    tuple(req, 2) ? answer(peerId, req[0], null, req[1]) : null,
  )

  // Validate the entire response before updating the generation floor. A
  // failed delta cannot replace a previously verified page.
  function decode(raw, from, offset, query, prev) {
    if (!tuple(raw, 7)) return
    const [next, seal, generation, slot, hashes, base, rows] = raw
    if (
      !cursor(next) ||
      (next && next <= offset) ||
      !Number.isSafeInteger(generation) ||
      generation < 1 ||
      !Number.isInteger(slot) ||
      slot < 0 ||
      slot >= SLOTS ||
      !Array.isArray(hashes) ||
      !hashes.length ||
      hashes.length > WIDTH ||
      !hashes.every(goodHash) ||
      new Set(hashes).size !== hashes.length ||
      !Array.isArray(rows) ||
      rows.length > hashes.length ||
      (query && !rows.length) ||
      (base !== '' && (!prev || prev.seal.id !== base)) ||
      !budget(from, 'checks', rows.length + 1) ||
      size(raw) > MAX_REPLY
    )
      return
    const id = issuer(seal, generation, slot, hashes)
    const peer = direct.get(from)
    if (!id || (id === from ? !source(peer) : !mirror(peer))) return
    const p = { id, seal, generation, slot, hashes, entries: [], from }
    const key = scope(p),
      floor = floors.get(key)
    if (
      (floor &&
        (generation < floor.generation ||
          (generation === floor.generation && (floor.retired || floor.id !== seal.id)))) ||
      (!floor && floors.size >= 256) ||
      (base && scope(prev) !== key)
    )
      return
    if (!floor && [...floors.values()].filter((item) => item.from === from).length >= 24) return
    const byHash = new Map()
    if (base) for (const e of prev.entries) byHash.set(leaf(e.row), e)
    for (const row of rows) {
      if (!tuple(row, 2)) return
      const [book, event] = row
      if (
        !goodFile(book) ||
        !goodHash(book.id) ||
        JSON.stringify(book) !== JSON.stringify(summary(book)) ||
        (query && !matchesBook(book, query))
      )
        return
      const record = readProvider(event)
      if (
        !record?.available ||
        record.peerId !== id ||
        record.key !== seal.pubkey ||
        record.digest !== book.id
      )
        return
      const h = leaf(row)
      if (!hashes.includes(h) || byHash.has(h)) return
      byHash.set(h, { row, record })
    }
    p.entries = hashes.map((h) => byHash.get(h)).filter(Boolean)
    if (
      p.entries.length !== (query ? rows.length : hashes.length) ||
      new Set(p.entries.map((e) => e.record.digest)).size !== p.entries.length
    )
      return
    if (!eligible(p, true) || !matchesCatalog(p)) return
    floors.set(key, {
      generation,
      id: seal.id,
      from: floor?.from ?? from,
      until: Date.now() + 65000,
    })
    return { page: p, next }
  }

  const supplier = (p) => source(p) || mirror(p)
  // Separate rotating cursors. Never copy the roster or restart at the
  // first legacy peer when announcements keep changing.
  function rotation(test) {
    let iterator
    return (limit) => {
      const ids = new Set()
      const scans = Math.min(direct.size, 128)
      for (let i = 0; i < scans && ids.size < limit; i++) {
        let pair = iterator?.next().value
        if (!pair) {
          iterator = direct.entries()
          pair = iterator.next().value
        }
        const [id, p] = pair
        if (validPeer(id) && test(p, id)) ids.add(id)
      }
      return ids
    }
  }
  const readers = rotation(serves)
  const suppliers = rotation((p, id) => supplier(p) && !pulling.has(id))

  async function request(action, id, offset, query, prev, signal) {
    const target = direct.get(id)
    const current = () =>
      !signal.aborted &&
      !closed() &&
      direct.get(id) === target &&
      (query ? serves(target) : can('cache') && supplier(target))
    if (!current() || !budget(id, 'probes')) return
    signal = AbortSignal.any([signal, AbortSignal.timeout(900)])
    let cancel
    const stopped = new Promise((resolve) => {
      cancel = () => resolve(null)
      signal.addEventListener('abort', cancel, { once: true })
    })
    try {
      const response = action.request(query ? [query, offset] : [offset, prev?.seal.id ?? ''], {
        target: id,
        signal,
        timeoutMs: 900,
      })
      const raw = await Promise.race([response, stopped])
      if (!current()) return
      return decode(raw, id, offset, query, prev)
    } catch {
      // A malformed or unavailable peer is a miss, never a listing.
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  // Keep one cursor per supplier. A bad base gets at most one full retry.
  const capacity = () => (conserving() ? CAPACITY / 2 : CAPACITY)
  const positions = new Map()
  async function pull(id, controller) {
    const offset = positions.get(id) ?? 0
    const prev = [...cache.values()].find((p) => p.from === id && p.offset === offset)
    const signal = controller.signal
    let result = await request(sync, id, offset, null, prev, signal)
    if (!result && prev && !signal.aborted)
      result = await request(sync, id, offset, null, null, signal)
    if (signal.aborted || !can('cache')) return
    if (!result) {
      positions.delete(id)
      return
    }
    const { next, page } = result
    // Charge the reconstructed page, including rows reused from a delta.
    if (
      size([
        0,
        page.seal,
        page.generation,
        page.slot,
        page.hashes,
        '',
        page.entries.map((e) => e.row),
      ]) > MAX_REPLY
    )
      return
    if (next && positions.size < 64) positions.set(id, next)
    else positions.delete(id)
    const key = scope(page)
    const old = cache.get(key)
    if (!eligible(page)) return
    // A mirror can reorder pages without changing their seals.
    if (prev && prev !== old) prev.offset = undefined
    if (old?.seal.id === page.seal.id) {
      if (old.from === id) old.offset = offset
      return
    }
    page.previous = old?.seal.id
    page.old = old?.hashes
    page.offset = offset
    cache.delete(key)
    const same = [...cache.values()].filter((p) => p.from === id)
    if (same.length >= 12) cache.delete(scope(same[0]))
    while (cache.size >= capacity()) cache.delete(cache.keys().next().value)
    cache.set(key, page)
    notify()
  }

  function schedule(delay) {
    if (can('cache') && (!timer || wake > performance.now() + delay)) {
      clearTimeout(timer)
      wake = performance.now() + delay
      timer = setTimeout(maintain, delay)
      timer.unref?.()
    }
  }
  function maintain() {
    timer = null
    prune()
    if (!can('cache')) return
    if (direct.size > 128) schedule(3500)
    for (const id of suppliers((conserving() ? 1 : 2) - pulling.size)) {
      const ctrl = new AbortController()
      pulling.set(id, ctrl)
      pull(id, ctrl).finally(() => {
        pulling.delete(id)
        schedule((positions.size ? 350 : 3500) * (conserving() ? 2 : 1))
      })
    }
  }

  function changed() {
    if (closed()) return
    prune()
    if (!can('cache')) {
      clearTimeout(timer)
      timer = null
      positions.clear()
    } else {
      for (const id of positions.keys()) if (!direct.has(id)) positions.delete(id)
      schedule(180)
    }
  }

  async function lookup(query, signal) {
    if (!queryOK(query) || (activeLookup && !activeLookup.aborted) || closed() || signal?.aborted)
      return []
    prune()
    const abort = AbortSignal.any([
      shutdown.signal,
      AbortSignal.timeout(1400),
      ...(signal ? [signal] : []),
    ])
    activeLookup = abort
    const candidates = []
    function collect(page, from) {
      for (const e of page.entries)
        if (matchesBook(e.row[0], query)) candidates.push({ page, from, e })
    }
    try {
      for (const page of cache.values()) if (!page.baseOnly) collect(page)
      if (!candidates.length) {
        const targets = [...readers(3)]
        await Promise.all(
          targets.map(async (id) => {
            let offset = 0
            for (let i = 0; i < 2 && !abort.aborted; i++) {
              const result = await request(find, id, offset, query, null, abort)
              if (!result) break
              collect(result.page, id)
              if (!result.next || candidates.length >= 6) break
              offset = result.next
            }
          }),
        )
      }
      if (signal?.aborted || closed()) return []
      // Give independent issuers a turn before returning more editions
      // from one source. Never let a single full page take every slot.
      const hints = new Map(),
        first = new Map()
      for (const { page, from, e } of candidates) {
        if (
          page.baseOnly ||
          !eligible(page) ||
          !matchesCatalog(page) ||
          (from ? !serves(direct.get(from)) : !can('cache'))
        )
          continue
        const { peerId, key, digest } = e.record
        if (!first.has(key)) first.set(key, key + digest)
        hints.set(key + digest, { peerId, key, digest, event: { ...e.row[1], tags: [] } })
      }
      const order = new Set([...first.values(), ...hints.keys()])
      return [...order].slice(0, 6).map((k) => hints.get(k))
    } finally {
      if (activeLookup === abort) activeLookup = null
    }
  }
  return {
    changed,
    reconcile,
    lookup,
    close() {
      shutdown.abort()
      clearTimeout(timer)
      for (const ctrl of pulling.values()) ctrl.abort()
      own.clear()
      cache.clear()
      positions.clear()
      floors.clear()
      peers.clear()
    },
  }
}
