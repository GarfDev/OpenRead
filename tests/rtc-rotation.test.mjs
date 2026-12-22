import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { v2 } from 'nostr-tools/nip44'
import { rtcHosts } from '../apps/web/rtc-hosts.js'

const topic = 'openread-rtc-v1'
const sdp = 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
const revision = 'a'.repeat(64)
const book = { name: 'orchard.txt', size: 1, id: 'b'.repeat(64) }
const now = () => Math.floor(Date.now() / 1000)
function host(options = {}) {
  const secret = generateSecretKey()
  const sign = (fields) => finalizeEvent({ created_at: now(), ...fields }, secret)
  const presence = (extra = {}) =>
    sign({ kind: 20744, tags: [['t', topic]], content: '', ...extra })
  const event = presence()
  return { secret, sign, presence, event, key: event.pubkey, calls: [], ...options }
}

// Real Nostr signatures, NIP-44 answers and binary framing. No sockets or ICE.
function setup(t, changed) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1700000000000 })
  const sockets = [],
    connections = [],
    offers = [],
    sources = new Map()
  const env = { sockets, connections, offers, sources, peak: 0 }
  function replace(key, value) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]))
  }
  replace('navigator', { onLine: true })
  replace(
    'WebSocket',
    class {
      readyState = 1
      constructor() {
        sockets.push(this)
      }
      send(raw) {
        const [kind, event] = JSON.parse(raw)
        if (kind === 'EVENT' && this === sockets.at(-1)) offers.push(event)
      }
      close() {
        this.readyState = 3
      }
    },
  )
  replace(
    'RTCPeerConnection',
    class {
      iceGatheringState = 'complete'
      constructor() {
        connections.push(this)
        env.peak = Math.max(env.peak, connections.filter((pc) => !pc.closed).length)
      }
      createOffer() {
        return { sdp: String(connections.indexOf(this)) }
      }
      setLocalDescription(desc) {
        this.localDescription = desc
      }
      createDataChannel() {
        this.dc = {
          readyState: 'open',
          send: (raw) => {
            const { op, seq, page, query } = JSON.parse(raw)
            const h = this.host
            h.calls.push(op)
            let body
            if (op === 'ping') body = h.revision || revision
            if (op === 'routing' || op === 'routing2') body = h.mask
            if (op === 'presence') body = JSON.stringify(h.hints)
            if (op === 'catalog') body = JSON.stringify(h.catalog(page))
            if (op === 'search2') body = JSON.stringify(h.results ?? [])
            if (op === 'search' && !h.hang)
              body = JSON.stringify(h.books?.filter((b) => b.name.includes(query)) ?? [])
            if (!body) return
            const bytes = body instanceof Uint8Array ? body : new TextEncoder().encode(body)
            for (let i = 0; i < bytes.length; i += 16000) {
              const part = bytes.subarray(i, i + 16000)
              const frame = new Uint8Array(5 + part.length)
              new DataView(frame.buffer).setUint32(0, seq)
              frame[4] = Number(i + part.length === bytes.length)
              frame.set(part, 5)
              this.dc.onmessage({ data: frame.buffer })
            }
          },
        }
        return this.dc
      }
      async setRemoteDescription() {
        this.dc.onopen()
      }
      close() {
        this.dc.readyState = 'closed'
        this.closed = true
      }
    },
  )
  const client = rtcHosts(
    (id, source) => {
      if (source) sources.set(source.rtcHost, source)
      else sources.delete(id.slice(4))
    },
    () => true,
    () => {},
    [],
    undefined,
    changed && (() => changed(client.hasMore())),
  )
  client.configure(true)
  t.after(() => client.configure(false))
  function relay(e) {
    sockets.at(-1).onmessage({ data: JSON.stringify(['EVENT', topic, e]) })
  }
  async function answer(h, description = sdp) {
    await setImmediate()
    if (!offers.some((e) => e.tags[0][1] === h.key)) await tick(625)
    const offer = offers.findLast((e) => e.tags[0][1] === h.key)
    assert.ok(offer)
    const key = v2.utils.getConversationKey(h.secret, offer.pubkey)
    const pc = connections[Number(v2.decrypt(offer.content, key))]
    pc.host = h
    const body = {
      routing: h.mask ? (h.routing ?? 1) : undefined,
      routingCompact: h.routingCompact,
      textSearch: h.textSearch,
      upp: h.upp,
      pieceSlots: h.pieceSlots,
      offer: offer.id,
      sdp: description,
      presence: !!h.hints,
      catalog: !!h.catalog,
    }
    relay(
      h.sign({
        kind: 20746,
        tags: [['p', offer.pubkey]],
        content: v2.encrypt(JSON.stringify(body), key),
      }),
    )
    await setImmediate()
  }
  function search(query = 'orchard') {
    client.query(query)
    for (const source of sources.values())
      source.search(query, new AbortController().signal).catch(() => {})
    return setImmediate()
  }
  async function tick(ms = 3000) {
    t.mock.timers.tick(ms)
    await setImmediate()
  }
  return Object.assign(env, { client, relay, answer, search, tick })
}

test('paced handshakes reach beyond 48 repeated announcements without evicting live hosts or sending queries', async (t) => {
  const e = setup(t)
  e.client.query('orchard')
  const hosts = Array.from({ length: 55 }, () => host())
  const announce = () => {
    for (const h of hosts) e.relay(h.presence())
  }
  announce()
  assert.equal(e.connections.length, 1)
  for (const [i, h] of hosts.entries()) {
    if (i && i % 24 === 0) announce()
    await e.answer(h)
    assert.equal(e.sources.size, i + 1)
  }
  assert.equal(e.peak, 55)
  assert.ok(hosts.every((h) => !h.calls.includes('search')))
  assert.ok(e.connections.every((pc) => !pc.closed))
  assert.deepEqual(
    e.offers.map((o) => o.tags[0][1]),
    hosts.map((h) => h.key),
  )
})

test('idle sampling grows slowly, demand resumes the queue and a hit stops further expansion', async (t) => {
  const changes = []
  const e = setup(t, (more) => changes.push(more))
  const hosts = Array.from({ length: 72 }, () => host())
  const byKey = new Map(hosts.map((h) => [h.key, h]))
  const announce = () => hosts.forEach((h) => e.relay(h.presence()))
  const accept = async (ticks) => {
    for (let i = 0; i < ticks; i++) {
      for (const offer of e.offers.slice(e.sources.size))
        await e.answer(byKey.get(offer.tags[0][1]))
      await e.tick(625)
    }
  }
  announce()
  await accept(24)
  const first = e.sources.size
  assert.ok(first >= 6 && first < hosts.length / 2)
  assert.equal(e.offers.length, first)
  assert.deepEqual(changes, [true])
  // Repeats in a stable order must leave verification capacity for later keys.
  announce()
  await accept(24)
  const idle = e.sources.size
  assert.ok(idle > first && idle < hosts.length / 2)
  assert.equal(e.offers.length, idle)
  assert.equal(e.client.hasMore(), true)
  const cancel = new AbortController()
  const transfer = e.sources.get(hosts[0].key).request(book.id, 0, cancel.signal)
  e.client.query('orchard')
  await accept(4)
  e.client.query('')
  const stopped = e.offers.length
  assert.ok(stopped > idle)
  cancel.abort()
  await assert.rejects(transfer, { name: 'AbortError' })
  announce()
  await accept(24)
  assert.equal(e.offers.length, stopped)
  assert.equal(e.client.hasMore(), true)
  e.client.query('orchard')
  for (let i = 0; i < 3; i++) {
    announce()
    await accept(24)
  }
  assert.equal(e.sources.size, hosts.length)
  assert.equal(e.offers.length, hosts.length)
  assert.equal(e.client.hasMore(), false)
  assert.equal(changes.at(-1), false)
  assert.ok(e.connections.every((pc) => !pc.closed))
  assert.ok(hosts.every((h) => !h.calls.includes('search')))
})

test('idle discovery keeps all six legacy hosts, grows with arrivals and replaces a lost source', async (t) => {
  const e = setup(t)
  const hosts = Array.from({ length: 36 }, () => host())
  for (const h of hosts.slice(0, 6)) {
    e.relay(h.event)
    await e.answer(h)
  }
  assert.equal(e.sources.size, 6)
  assert.equal(e.client.hasMore(), false)
  for (const h of hosts.slice(6)) e.relay(h.event)
  for (let i = 6; i < hosts.length; i++) {
    await e.tick(625)
    if (e.offers.length === i) break
    await e.answer(hosts[i])
  }
  const idle = e.sources.size
  assert.ok(idle > 6 && idle < hosts.length)
  e.connections[0].dc.onclose()
  await e.answer(hosts[idle])
  assert.equal(e.sources.size, idle)
  assert.equal(e.connections.filter((pc) => pc.closed).length, 1)
  assert.ok(hosts.every((h) => h.calls.every((op) => op === 'ping')))
})

test('stalled offers bound negotiations, recover on timeout and Off drops all demand and leases', async (t) => {
  const changes = []
  const e = setup(t, (more) => changes.push(more))
  const hosts = Array.from({ length: 24 }, () => host())
  e.client.query(book.id)
  for (const h of hosts) e.relay(h.event)
  for (let i = 0; i < 30; i++) await e.tick(625)
  assert.equal(e.offers.length, 8)
  assert.ok(e.client.hasMore())
  await e.tick(6250)
  await e.answer(hosts[8])
  assert.equal(e.sources.size, 1)
  assert.equal(e.peak, 8)
  await e.tick(6000)
  assert.equal(e.client.hasMore(), false)
  assert.equal(changes.at(-1), false)
  e.relay(host().event)
  e.relay(host().event)
  assert.ok(e.client.hasMore())
  e.client.configure(false)
  const attempts = e.connections.length
  assert.equal(e.client.hasMore(), false)
  assert.equal(changes.at(-1), false)
  assert.ok(e.connections.every((pc) => pc.closed))
  e.relay(host().event)
  e.client.resume()
  await e.tick(30000)
  assert.equal(e.connections.length, attempts)
  assert.equal(e.client.relays().length, 0)
})

test('an unresponsive handshake and a pending piece transfer do not block new peers', async (t) => {
  const e = setup(t)
  const hosts = Array.from({ length: 7 }, () => host())
  for (const h of hosts) e.relay(h.event)
  await e.answer(hosts[1])
  const cancel = new AbortController()
  const transfer = e.sources.get(hosts[1].key).request(book.id, 0, cancel.signal)
  for (const h of hosts.slice(2)) await e.answer(h)
  assert.equal(e.sources.size, 6)
  assert.ok(!e.connections[1].closed)
  cancel.abort()
  await assert.rejects(transfer, { name: 'AbortError' })
})

test('ignore forged, stale, extended and oversized samples and invalid SDP before opening', async (t) => {
  const e = setup(t)
  const h = host(),
    invalid = host({
      hints: [
        { ...h.event, sig: '0'.repeat(128) },
        h.presence({ created_at: now() - 31 }),
        { ...h.event, url: 'http://127.0.0.1' },
        h.presence({ content: 'http://127.0.0.1' }),
      ],
    })
  const excessive = host({ hints: Array(5).fill(h.event) })
  const huge = host({ hints: [{ ...h.event, extra: 'x'.repeat(4096) }] })
  for (const peer of [invalid, excessive, huge]) e.relay(peer.event)
  await e.answer(invalid, sdp + sdp)
  await e.answer(invalid, sdp + 'a=candidate:1\r\n'.repeat(33))
  await e.answer(invalid, 'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n')
  assert.equal(invalid.calls.length, 0)
  for (const peer of [invalid, excessive, huge]) await e.answer(peer)
  await e.tick(1250)
  assert.equal(e.offers.length, 3)
  assert.equal(e.sources.size, 2)
  assert.equal(e.client.hasMore(), false)
})

test('failed dials cannot exhaust the answer budget or jump over waiting peers', async (t) => {
  const e = setup(t)
  const hosts = Array.from({ length: 12 }, () => host())
  for (const h of hosts) e.relay(h.event)
  await e.answer(hosts[0])
  for (let i = 1; i <= 7; i++) {
    await e.tick(625)
    e.connections.at(-1).dc.onclose()
    e.relay(hosts[i].presence())
  }
  assert.equal(e.offers.length, 8)
  for (let i = 8; i < hosts.length; i++) await e.answer(hosts[i])
  assert.deepEqual(
    e.offers.map((o) => o.tags[0][1]),
    hosts.map((h) => h.key),
  )
  await e.tick(625)
  assert.equal(e.offers.at(-1).tags[0][1], hosts[2].key)
})

test('expire queued leases, reject future replays and clear all waiting peers across pause', async (t) => {
  const e = setup(t)
  const first = host(),
    expired = host(),
    future = host().presence({ created_at: now() + 25 })
  e.relay(first.event)
  e.relay(expired.presence({ created_at: now() - 30 }))
  e.relay(future)
  await e.answer(first)
  await e.tick(31000)
  e.relay(future)
  await e.tick(1000)
  assert.equal(e.offers.length, 1)
  assert.equal(e.client.hasMore(), false)
  e.relay(host().event)
  e.relay(host().event)
  e.client.pause()
  e.client.resume()
  await e.tick(1000)
  assert.equal(e.offers.length, 1)
  e.relay(first.presence())
  await setImmediate()
  assert.notEqual(e.offers.at(-1).pubkey, e.offers[0].pubkey)
})

test('a skipped large catalog preserves both query hits and misses, including after a revision change', async (t) => {
  const e = setup(t)
  const large = host({
    books: [book],
    catalog: (page) => ({
      page,
      pages: 400,
      revision: large.revision || revision,
      version: 2,
      books: [{ ...book, id: page.toString(16).padStart(64, '0') }],
      pad: 'x'.repeat(94000),
    }),
  })
  e.relay(large.event)
  await e.answer(large)
  await e.search()
  for (let i = 0; i < 3; i++) await e.tick(500)
  assert.ok(e.sources.get(large.key).books.has(book.id))
  const pages = large.calls.filter((op) => op === 'catalog').length
  await e.tick(8500)
  assert.equal(large.calls.filter((op) => op === 'catalog').length, pages)
  large.revision = 'c'.repeat(64)
  await e.tick(10000)
  assert.equal(e.sources.get(large.key).revision, large.revision)
  await e.search('absent')
  for (let i = 0; i < 3; i++) await e.tick(500)
  assert.equal(e.sources.get(large.key).searched, 'absent')
})

test('two concurrent automatic catalogs share 32 MiB with retained books, skipped peers retry after release', async (t) => {
  const e = setup(t)
  const padded = () =>
    host({
      books: [book],
      catalog: (page) => ({
        version: 2,
        revision,
        page,
        pages: 200,
        books: [{ ...book, id: page.toString(16).padStart(64, '0') }],
        pad: 'x'.repeat(94000),
      }),
    })
  const first = padded(),
    second = padded()
  for (const h of [first, second]) e.relay(h.event)
  await e.answer(first)
  await e.answer(second)
  await e.tick(500)
  await e.tick(500)
  assert.equal(e.sources.get(first.key).books.size, 200)
  assert.ok(!e.sources.get(second.key).synced)
  await e.search()
  assert.ok(e.sources.get(second.key).books.has(book.id))
  const pages = second.calls.filter((op) => op === 'catalog').length
  await e.tick(10000)
  assert.equal(second.calls.filter((op) => op === 'catalog').length, pages)
  e.connections[0].dc.onclose()
  await e.tick(10000)
  await e.tick(500)
  await e.tick(500)
  assert.equal(e.sources.get(second.key).books.size, 200)
})

test('queued catalogs stay searchable and responsive until a sync slot opens', async (t) => {
  const e = setup(t)
  const stalled = () => host({ catalog: () => undefined })
  const later = host({
    books: [book],
    catalog: () => ({ version: 2, revision, page: 0, pages: 1, books: [book] }),
  })
  const hosts = [stalled(), stalled(), later]
  for (const h of hosts) e.relay(h.event)
  for (const h of hosts) await e.answer(h)
  assert.deepEqual(later.calls, ['ping'])
  await e.search()
  assert.ok(e.sources.get(later.key).books.has(book.id))
  await e.tick(10000)
  assert.deepEqual(later.calls, ['ping', 'search', 'ping'])
  e.connections[0].dc.onclose()
  await setImmediate()
  assert.ok(e.sources.get(later.key).synced)
  assert.equal(later.calls.filter((op) => op === 'catalog').length, 1)
})

test('presence samples stay paced and refresh an active search after 45 seconds without sending the term', async (t) => {
  const e = setup(t)
  const hidden = host()
  const bridges = Array.from({ length: 6 }, () => host({ hints: [] }))
  for (const h of bridges) e.relay(h.event)
  for (const h of bridges) await e.answer(h)
  const samples = () =>
    bridges.reduce((n, h) => n + h.calls.filter((op) => op === 'presence').length, 0)
  assert.equal(samples(), 3)
  for (let i = 0; i < 3; i++) await e.tick(1250)
  assert.equal(samples(), 6)
  await e.tick(15000)
  e.client.query('orchard')
  assert.equal(samples(), 7)
  e.client.query('')
  await e.tick(5000)
  assert.equal(samples(), 7)
  e.client.query('orchard')
  for (let i = 0; i < 48; i++) await e.tick(1250)
  bridges[5].hints = [hidden.presence()]
  for (let i = 0; i < 20; i++) await e.tick(1250)
  assert.ok(e.offers.some((o) => o.tags[0][1] === hidden.key))
  assert.ok(bridges.every((h) => !h.calls.includes('search')))
})

test('routing is capability gated and never reused across heartbeat revisions', async (t) => {
  const e = setup(t)
  const old = host()
  const modern = host({ mask: revision + 'x'.repeat(1024) })
  for (const h of [old, modern]) {
    e.relay(h.event)
    await e.answer(h)
  }
  assert.equal(old.calls.includes('routing'), false)
  assert.equal(e.sources.get(modern.key).routing.length, 1024)
  modern.revision = 'c'.repeat(64)
  await e.tick(10000)
  assert.equal(e.sources.get(modern.key).routing, undefined)
  assert.equal(e.sources.get(modern.key).revision, modern.revision)
  assert.equal(modern.calls.filter((x) => x === 'routing').length, 2)
})

test('a broken resync cannot keep a match from a superseded revision', async (t) => {
  const e = setup(t)
  const h = host({ catalog: () => ({ version: 2, revision, page: 0, pages: 1, books: [book] }) })
  e.relay(h.event)
  await e.answer(h)
  assert.equal(e.sources.get(h.key).synced, true)
  h.revision = 'd'.repeat(64)
  await e.tick(10000)
  const current = e.sources.get(h.key)
  assert.equal(current.revision, h.revision)
  assert.ok(!current.synced)
  assert.equal(current.books.size, 0)
})

function marker(rev, ...bytes) {
  return Uint8Array.from([...new TextEncoder().encode(rev), ...bytes])
}

test('negotiated routing2 accepts exact saturation, keeps full masks and resets on revision change', async (t) => {
  const e = setup(t)
  const full = revision + 'x'.repeat(1024)
  const compact = host({ routingCompact: 1, mask: marker(revision, 255) })
  const sparse = host({ routingCompact: 1, mask: full })
  const legacy = host({ mask: full })
  for (const h of [compact, sparse, legacy]) {
    e.relay(h.event)
    await e.answer(h)
  }
  assert.deepEqual(compact.calls, ['ping', 'routing2'])
  assert.deepEqual(sparse.calls, ['ping', 'routing2'])
  assert.deepEqual(legacy.calls, ['ping', 'routing'])
  assert.deepEqual(e.sources.get(compact.key).routing, new Uint8Array(1024).fill(255))
  assert.deepEqual(e.sources.get(sparse.key).routing, e.sources.get(legacy.key).routing)
  await e.tick(10000)
  assert.equal(compact.calls.filter((x) => x === 'routing2').length, 1)
  compact.revision = 'd'.repeat(64)
  await e.tick(10000)
  assert.equal(e.sources.get(compact.key).routing, undefined)
  compact.revision = 'e'.repeat(64)
  compact.mask = compact.revision + 'b'.repeat(1024)
  await e.tick(10000)
  assert.deepEqual(e.sources.get(compact.key).routing, new Uint8Array(1024).fill(98))
})

test('malformed and unnegotiated short masks never influence routing or suppress search', async (t) => {
  const e = setup(t)
  for (const [capability, routing, bytes, op] of [
    [undefined, 1, [255], 'routing'],
    [true, 1, [255], 'routing'],
    [2, 1, [255], 'routing'],
    [1, 0, [255], undefined],
    [1, 1, [], 'routing2'],
    [1, 1, [0], 'routing2'],
    [1, 1, [255, 255], 'routing2'],
  ]) {
    const h = host({
      routingCompact: capability,
      routing,
      mask: marker(revision, ...bytes),
      books: [book],
    })
    e.relay(h.event)
    await e.answer(h)
    assert.deepEqual(h.calls, op ? ['ping', op] : ['ping'])
    const source = e.sources.get(h.key)
    assert.equal(source.routing, undefined)
    assert.equal(await source.search('orchard', new AbortController().signal), 1)
    assert.ok(e.sources.get(h.key).books.has(book.id))
  }
})

test('use search2 only after explicit negotiation and recheck all edition terms locally', async (t) => {
  const e = setup(t)
  const text = host({
    textSearch: 1,
    results: [{ ...book, title: 'Truyện Kiều', edition: { author: 'Nguyễn Du', year: 2024 } }],
  })
  const old = host()
  const unknown = host({ textSearch: '1' })
  for (const h of [text, old, unknown]) {
    e.relay(h.event)
    await e.answer(h)
  }
  await e.search('kieu 2024 nguyen')
  assert.equal(e.sources.get(text.key).books.get(book.id).title, 'Truyện Kiều')
  for (const h of [old, unknown]) assert.deepEqual(h.calls, ['ping', 'search'])
  const { lookup } = e.sources.get(text.key)
  await assert.rejects(lookup('kieu 1999', new AbortController().signal), /Invalid results/)
  await lookup(book.id, new AbortController().signal)
  assert.deepEqual(text.calls, ['ping', 'search2', 'search2', 'search'])
})

test('only a negotiated UPP answer offers a bounded native transfer window', async (t) => {
  const e = setup(t)
  for (const [upp, pieceSlots, expected] of [
    [1, 1, 1],
    [undefined, 1, undefined],
    [1, 8, undefined],
  ]) {
    const h = host({ upp, pieceSlots })
    e.relay(h.presence())
    await e.answer(h)
    assert.equal(e.sources.get(h.key).pieceSlots, expected)
    await e.tick(1000)
  }
})
