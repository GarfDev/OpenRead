import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { v2 } from 'nostr-tools/nip44'
import { rtcHosts } from '../rtc-hosts.js'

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
function setup(t) {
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
            if (op === 'presence') body = JSON.stringify(h.hints)
            if (op === 'catalog') body = JSON.stringify(h.catalog(page))
            if (op === 'search' && !h.hang)
              body = JSON.stringify(h.books?.filter((b) => b.name.includes(query)) ?? [])
            if (!body) return
            const bytes = new TextEncoder().encode(body)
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
    () => env.wanted,
  )
  client.configure(true)
  t.after(() => client.configure(false))
  function relay(e) {
    sockets.at(-1).onmessage({ data: JSON.stringify(['EVENT', topic, e]) })
  }
  async function answer(h, description = sdp) {
    await setImmediate()
    const offer = offers.findLast((e) => e.tags[0][1] === h.key)
    assert.ok(offer)
    const key = v2.utils.getConversationKey(h.secret, offer.pubkey)
    const pc = connections[Number(v2.decrypt(offer.content, key))]
    pc.host = h
    const body = { offer: offer.id, sdp: description, presence: !!h.hints, catalog: !!h.catalog }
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

test('encrypted hints find a later live host after misses, without evicting a transfer or a hit', async (t) => {
  const e = setup(t)
  const hit = host({ books: [book] }),
    other = host()
  const first = [host({ hints: [hit.event, hit.event, other.event] }), host(), host(), host()]
  for (const h of first) e.relay(h.event)
  for (const h of first) await e.answer(h)
  assert.equal(first[0].calls.filter((x) => x === 'presence').length, 1)
  assert.ok(first.slice(1).every((h) => !h.calls.includes('presence')))
  await e.tick()
  assert.equal(e.offers.length, 4)
  e.wanted = book.id
  await e.search()
  await e.tick()
  assert.equal(e.offers.length, 4)
  e.wanted = null
  e.relay(other.presence())
  await e.tick()
  await e.answer(hit)
  await e.search()
  assert.ok(e.sources.get(hit.key).books.has(book.id))
  await e.tick(6000)
  assert.equal(e.peak, 4)
  assert.equal(e.offers.length, 5)
  assert.ok(e.offers.every((o) => o.kind === 20745))
})

test('a pending connection and a hanging search do not block rotating a known miss', async (t) => {
  const e = setup(t)
  const hosts = [host(), host({ hang: true }), host(), host(), host(), host()]
  for (const h of hosts) e.relay(h.event)
  for (const h of hosts.slice(1, 4)) await e.answer(h)
  await e.search()
  await e.tick()
  assert.equal(e.offers.at(-1).tags[0][1], hosts[4].key)
  assert.ok(!e.connections[0].closed && !e.connections[1].closed)
  await e.answer(hosts[4])
  await e.search()
  await e.tick()
  assert.equal(e.offers.at(-1).tags[0][1], hosts[5].key)
  assert.equal(e.peak, 4)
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
  assert.equal(e.offers.length, 3)
  assert.equal(e.sources.size, 2)
})

test('a presence flood leaves room for answers and limits repeated failed dials', async (t) => {
  const e = setup(t)
  const first = host()
  e.relay(first.event)
  for (let i = 0; i < 60; i++) e.relay(first.event)
  await e.answer(first)
  assert.equal(e.sources.size, 1)
  await e.tick(5000)
  for (let i = 0; i < 12; i++) {
    e.relay(host().event)
    e.connections.at(-1).dc.onclose()
    await setImmediate()
  }
  assert.equal(e.connections.length, 9)
  assert.equal(e.peak, 2)
})

test('future-dated replay cannot renew a cached lease, pause drops candidates and changes keys', async (t) => {
  const e = setup(t)
  const hosts = Array.from({ length: 4 }, () => host())
  for (const h of hosts) e.relay(h.event)
  for (const h of hosts) await e.answer(h)
  const future = host().presence({ created_at: now() + 25 })
  e.relay(future)
  for (let i = 0; i < 4; i++) await e.tick(8000)
  e.relay(future)
  await e.search()
  await e.tick()
  assert.equal(e.offers.length, 4)
  e.relay(host().event)
  e.client.pause()
  e.client.resume()
  await e.tick()
  assert.equal(e.offers.length, 4)
  e.relay(hosts[0].presence())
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
  const small = host({ catalog: () => ({ version: 2, revision, page: 0, pages: 1, books: [] }) })
  const others = [small, host(), host(), host()]
  e.relay(large.event)
  for (const h of others) e.relay(h.event)
  await e.answer(large)
  for (const h of others.slice(0, 3)) await e.answer(h)
  await e.search()
  for (let i = 0; i < 3; i++) await e.tick(500)
  assert.ok(e.sources.get(large.key).books.has(book.id))
  await e.tick()
  assert.equal(e.offers.length, 4)
  large.revision = 'c'.repeat(64)
  await e.tick(5500)
  assert.equal(e.sources.get(large.key).revision, large.revision)
  await e.search('absent')
  for (let i = 0; i < 3; i++) await e.tick(500)
  assert.equal(e.sources.get(large.key).searched, 'absent')
  await e.tick()
  assert.equal(e.offers.length, 5)
  assert.ok(!small.calls.includes('search'))
})

test('repeat notifications do not extend the search deadline, clearing allows a fresh search', async (t) => {
  const e = setup(t)
  const hosts = Array.from({ length: 4 }, () => host())
  for (const h of hosts) e.relay(h.event)
  for (const h of hosts) await e.answer(h)
  await e.search()
  for (let i = 0; i < 5; i++) {
    await e.tick(10000)
    e.client.query('orchard')
  }
  e.relay(host().event)
  await e.tick()
  assert.equal(e.offers.length, 4)
  e.client.query('')
  await e.search()
  await e.tick()
  assert.equal(e.offers.length, 5)
})

test('resume starts a fresh window for an unchanged visible query and uses only fresh peers', async (t) => {
  const e = setup(t)
  e.client.query('orchard')
  e.client.pause()
  await e.tick(60000)
  e.client.resume()
  const hosts = Array.from({ length: 5 }, () => host())
  for (const h of hosts) e.relay(h.event)
  for (const h of hosts.slice(0, 4)) await e.answer(h)
  for (const source of e.sources.values())
    await source.search('orchard', new AbortController().signal)
  await e.tick()
  assert.equal(e.offers.at(-1).tags[0][1], hosts[4].key)
})

test('an idle channel refreshes expired hints only on misses, at most once per 15 seconds', async (t) => {
  const e = setup(t)
  const hidden = host({ books: [book] })
  const bridge = host({ hints: [hidden.event] })
  const hosts = [bridge, host(), host(), host()]
  for (const h of hosts) e.relay(h.event)
  for (const h of hosts) await e.answer(h)
  for (let i = 0; i < 4; i++) await e.tick(10000)
  const samples = () => bridge.calls.filter((op) => op === 'presence').length
  assert.equal(samples(), 1)
  bridge.hints = []
  await e.search()
  await e.tick()
  assert.equal(samples(), 2)
  assert.equal(e.offers.length, 4)
  await e.search('different')
  await e.tick()
  assert.equal(samples(), 2)
  bridge.hints = [hidden.presence()]
  await e.tick(10000)
  await e.search('orchard')
  await e.tick()
  assert.equal(samples(), 3)
  await e.tick()
  await e.answer(hidden)
  await e.search()
  assert.ok(e.sources.get(hidden.key).books.has(book.id))
  assert.equal(e.peak, 4)
})
