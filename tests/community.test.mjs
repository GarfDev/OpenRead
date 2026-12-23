// Exercise the real Trystero strategy with signed events and no network.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { hashTopic } from '@trystero-p2p/core'
import { finalizeEvent, generateSecretKey, verifyEvent } from 'nostr-tools/pure'
import { createCommunity } from '../apps/web/community.js'
import { stopKind, stopTags } from '../apps/web/listing-stops.js'
import { demandGap, firstCatalogWait, neighborIds, shouldReply } from '../apps/web/neighbors.js'

const appId = 'openread-p2p-v3'
const url = 'ws://127.0.0.1:8137'
const roomPath = JSON.stringify(['Trystero', appId, 'community'])
const root = await hashTopic(roomPath)
const target = (peerId) => hashTopic(JSON.stringify([roomPath, peerId]))
const ids = Array.from({ length: 12 }, (_, i) => String(i).padStart(20, '0'))

async function setup(t, urls = [url]) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1700000000000 })
  const events = []
  const listeners = []
  const published = () => new Promise((resolve) => listeners.push(resolve))
  const sockets = []
  const original = globalThis.WebSocket
  globalThis.WebSocket = class {
    constructor(endpoint) {
      this.frames = []
      this.url = endpoint
      this.readyState = 1
      sockets.push(this)
      queueMicrotask(() => this.onopen?.())
    }
    send(data) {
      const [op, body, filter] = JSON.parse(data)
      this.frames.push(JSON.parse(data))
      if (op === 'REQ' && filter['#x']) Object.assign(this, { sub: body, filter })
      if (op === 'EVENT') {
        events.push(body)
        listeners.shift()?.()
      }
    }
    close() {
      this.readyState = 3
      this.onclose?.()
    }
  }
  let changes = 0
  const net = createCommunity(() => changes++)
  assert.deepEqual(net.getRelaySockets(), {})
  assert(!net.hasMore())
  const open = () => net.joinRoom({ appId, relayConfig: { urls } }, 'community')
  const ready = published()
  const room = open()
  t.after(async () => {
    await room.leave()
    globalThis.WebSocket = original
  })
  await room.ready
  await ready
  const { peerId: self } = await room.getSelf()
  const tick = async (ms) => {
    t.mock.timers.tick(ms)
    await setImmediate()
  }
  await tick(0)
  const sock = sockets[0]
  assert.deepEqual(Object.keys(net.getRelaySockets()), [...urls].sort().slice(0, 2))
  assert.deepEqual(sock.filter['#x'], [root, await target(self)])
  assert.equal(sock.filter.kinds[0], 24112)
  assert(verifyEvent(events[0]))
  const secret = generateSecretKey()
  const sign = (msg, direct = false, extra = {}, key = secret) =>
    finalizeEvent(
      {
        kind: sock.filter.kinds[Number(direct)],
        tags: [['x', sock.filter['#x'][Number(direct)]]],
        created_at: Math.floor(Date.now() / 1000),
        content: JSON.stringify(msg),
        ...extra,
      },
      key,
    )
  const receive = (event, sub = sock.sub) =>
    sock.onmessage({ data: JSON.stringify(['EVENT', sub, event]) })
  const dials = () =>
    events
      .filter((e) => e.tags[0][1] !== root && !JSON.parse(e.content).response)
      .map((e) => e.tags[0][1])
  return {
    net,
    self,
    room,
    open,
    sockets,
    events,
    sign,
    receive,
    tick,
    dials,
    published,
    changes: () => changes,
  }
}

test('idle dials follow the ring, demand expands at a pending-dependent pace and can stop', async (t) => {
  const { self, net, sign, receive, tick, dials } = await setup(t)
  // Smaller IDs get directed pings from core without allocating an RTC transport.
  const expected = await Promise.all([...neighborIds(self, ids)].map(target))
  const all = await Promise.all(ids.map(target))
  for (const peerId of ids) receive(sign({ peerId, nonce: 'legacy' }))
  assert(net.hasMore())
  assert.deepEqual(dials(), [])
  for (let i = 0; i < 120; i++) await tick(100)
  assert.deepEqual(dials().sort(), expected.sort())
  net.expand(true)
  await tick(10)
  await tick(10)
  assert.equal(dials().length, expected.length + 1)
  net.expand(false)
  for (let i = 0; i < 30; i++) await tick(100)
  assert.equal(dials().length, expected.length + 1)
  net.expand(true)
  for (let i = 0; i < 160; i++) await tick(100)
  assert.deepEqual(dials().sort(), all.sort())
})

test('only fresh, authentic presence enters the roster and directed control bypasses a root burst', async (t) => {
  const { net, self, sign, receive, changes, dials, tick, published } = await setup(t)
  const msg = { peerId: ids[0] }
  const good = sign(msg)
  receive({ ...good, sig: '0'.repeat(128) })
  receive(sign({ peerId: self }))
  receive(sign({ peerId: 'bad' }))
  receive(sign({ ...msg, hello: [] }))
  receive(sign({ ...msg, nonce: {} }))
  receive(sign({ ...msg, offer: 'invalid' }))
  receive(sign(msg, false, { created_at: good.created_at - 61 }))
  receive(sign(msg, false, { created_at: good.created_at + 31 }))
  receive(sign(msg, false, { kind: 24113 }))
  receive(good, 'other')
  assert(!net.hasMore())
  receive(good)
  receive(good)
  assert.equal(changes(), 1)
  for (let i = 0; i < 80; i++) receive(sign({ ...msg, nonce: String(i) }))
  const direct = sign({ peerId: ids[1] }, true)
  const topic = await target(ids[1])
  const sent = published()
  receive(direct)
  receive(direct)
  await sent
  await tick(0)
  assert.deepEqual(dials(), [topic])
  await tick(91000)
  assert(!net.hasMore())
})

test('arrival replies coalesce, reconnect resubscribes and leaving retires the signer', async (t) => {
  const { room, net, sockets, events, open, tick, sign, receive, published } = await setup(t)
  const beacons = () => events.filter((e) => e.tags[0][1] === root)
  const first = beacons()[0]
  assert(JSON.parse(first.content).hello)
  for (const ms of [240, 540, 1340, 5400, 5100]) await tick(ms)
  const count = beacons().length
  receive(sign({ peerId: ids[0], nonce: 'stock' }))
  await tick(500)
  assert.equal(beacons().length, count + 1)
  for (const peerId of ids) receive(sign({ peerId, hello: true }))
  await tick(5500)
  assert.equal(beacons().length, count + 2)
  assert(!JSON.parse(beacons().at(-1).content).hello)
  sockets[0].close()
  await tick(3500)
  assert.notEqual(sockets[1].sub, sockets[0].sub)
  assert.equal(beacons().at(-1).pubkey, first.pubkey)
  await room.leave()
  assert.deepEqual(net.getRelaySockets(), {})
  assert(!net.hasMore())
  const sent = events.length
  await tick(120000)
  assert.equal(events.length, sent)
  const announced = published()
  const fresh = open()
  await fresh.ready
  await announced
  await tick(0)
  assert.notEqual(beacons().at(-1).pubkey, first.pubkey)
  await fresh.leave()
})

test('referrals prioritize only fresh roster entries and cancellation restores idle policy', async (t) => {
  const { self, net, sign, receive, tick, dials } = await setup(t)
  assert.equal(net.self(), self)
  const outside = ids.filter((id) => !neighborIds(self, ids).has(id))
  const a = new AbortController()
  const b = new AbortController()
  assert(!net.prefer(outside[0], a.signal))
  for (const peerId of ids) receive(sign({ peerId }))
  assert(net.prefer(outside[0], a.signal))
  assert(net.prefer(outside[1], b.signal))
  a.abort()
  for (let i = 0; i < 100; i++) await tick(100)
  assert.equal(dials()[0], await target(outside[1]))
  assert(!dials().includes(await target(outside[0])))
  await tick(92000)
  assert(!net.prefer(outside[0], b.signal))
})

test('an active search starts sooner without accelerating stalled negotiations', async (t) => {
  const { net, sign, receive, tick, dials } = await setup(t)
  for (const peerId of ids) receive(sign({ peerId }))
  await tick(250)
  net.expand(true)
  await tick(99)
  assert.equal(dials().length, 0)
  await tick(1)
  await tick(0)
  assert.equal(dials().length, 1)
  await tick(319)
  assert.equal(dials().length, 1)
  await tick(1)
  await tick(0)
  assert.equal(dials().length, 2)
  net.expand(false)
})

const urls = Array.from({ length: 5 }, (_, i) => 'ws://127.0.0.1:' + (8137 + i))
const incoming = (...frame) => ({ data: JSON.stringify(frame) })

test('only a fresh signed answer on the issuing route can introduce a candidate', async (t) => {
  const { sockets, net, sign, receive, changes, tick, dials } = await setup(t, urls)
  const [a, b] = sockets
  const hello = a.frames.find(([op]) => op === 'EVENT')[1]
  assert.match(JSON.parse(hello.content).nonce, /^or1:[0-9A-Za-z]{24}$/)
  const msg = { peerId: ids[0], response: hello.id }
  const good = sign(msg, true)
  a.onmessage(incoming('OK', hello.id, true, ''))
  receive(sign({ peerId: ids[1], pong: true }, true))
  receive(sign({ ...msg, offer: 'junk' }, true))
  receive(sign({ ...msg, response: 'wrong' }, true))
  receive(sign(msg, true, { created_at: hello.created_at - 6 }))
  receive(sign(msg, true, { created_at: hello.created_at + 3 }))
  receive({ ...good, sig: 'a'.repeat(128) })
  b.onmessage(incoming('EVENT', b.sub, good))
  await tick(0)
  assert(!net.hasMore())
  assert.deepEqual(dials(), [])
  await tick(1200)
  receive(good)
  receive(good)
  assert.equal(changes(), 1)
  assert(net.hasMore())
  for (let i = 0; i < 5; i++) await tick(1000)
  receive(sign({ ...msg, peerId: ids[1] }, true))
  assert.equal(changes(), 1)
})

test('a burst of signed challenges gets one signed, directed response and no echo', async (t) => {
  const { events, sign, receive, tick, published, changes } = await setup(t)
  const msg = { peerId: ids[0], hello: true, nonce: 'or1:' + 'a'.repeat(24) }
  const hello = sign(msg)
  receive(sign({ ...msg, hello: false }))
  receive(sign({ ...msg, nonce: 'or1:bad' }))
  receive(sign(msg, false, { created_at: hello.created_at - 6 }))
  assert.equal(changes(), 0)
  const sent = published()
  receive(hello)
  receive(hello)
  receive(sign({ ...msg, peerId: ids[1] }))
  await tick(310)
  await sent
  assert.equal(events.length, 2)
  const [own, reply] = events
  assert.equal(reply.tags[0][1], await target(ids[0]))
  assert.equal(reply.pubkey, own.pubkey)
  assert(verifyEvent(reply))
  assert.deepEqual(JSON.parse(reply.content), {
    peerId: JSON.parse(own.content).peerId,
    response: hello.id,
  })
  await tick(400)
  assert.equal(events.length, 2)
})

test('shared slots overlap, expand after relay loss and retire late callbacks on leave', async (t) => {
  const { net, sockets, room, tick, sign, changes } = await setup(t, [...urls].reverse())
  const active = () => Object.keys(net.getRelaySockets())
  const old = sockets[0]
  const late = old.onmessage
  for (let i = 0; i < 5; i++) await tick(1000)
  assert.deepEqual(active(), urls.slice(0, 3))
  for (let i = 0; i < 2; i++) await tick(1000)
  assert.deepEqual(active(), urls.slice(1, 3))
  assert.equal(old.readyState, 3)
  late(incoming('EVENT', old.sub, sign({ peerId: ids[0] })))
  assert.equal(changes(), 0)
  t.mock.method(Math, 'random', () => 0.9)
  sockets[1].close()
  await tick(1000)
  assert.deepEqual(active(), urls.slice(1, 4))
  assert.equal(sockets.at(-1).url, urls[3])
  net.expand(true)
  const open = sockets.at(-1)
  const delayed = open.onmessage
  await room.leave()
  const count = sockets.length
  delayed(incoming('EVENT', open.sub, sign({ peerId: ids[1] })))
  await tick(90000)
  assert.equal(sockets.length, count)
  assert.equal(changes(), 0)
  assert(sockets.every((s) => urls.includes(s.url) && s.readyState === 3))
})

test('one silent retry, backoff on CLOSED and no resubscription after leave', async (t) => {
  const { sockets, tick, room, events, sign, receive, changes } = await setup(t)
  t.mock.method(Math, 'random', () => 0.5)
  const [s] = sockets
  const challenges = () => events.filter((e) => JSON.parse(e.content).hello)
  const first = s.sub
  await tick(1200)
  await tick(3000)
  assert.equal(challenges().length, 2)
  s.onmessage(incoming('CLOSED', first, 'busy'))
  await tick(1499)
  assert.equal(s.sub, first)
  await tick(1)
  assert.notEqual(s.sub, first)
  receive(sign({ peerId: ids[0], response: events[0].id }, true))
  assert.equal(changes(), 0)
  const second = s.sub
  s.onmessage(incoming('CLOSED', second, 'busy'))
  await tick(2999)
  assert.equal(s.sub, second)
  await tick(1)
  assert.notEqual(s.sub, second)
  s.onmessage(incoming('CLOSED', s.sub, 'busy'))
  await room.leave()
  const count = s.frames.length
  await tick(90000)
  assert.equal(s.frames.length, count)
  assert.equal(sockets.length, 1)
})

test('a noisy signer cannot spend another source’s entire presence budget', async (t) => {
  const { sign, receive, changes, tick } = await setup(t)
  for (let i = 0; i < 30; i++) receive(sign({ peerId: String(i).padStart(20, '0') }))
  assert.equal(changes(), 16)
  receive(sign({ peerId: 'h'.repeat(20) }, false, {}, generateSecretKey()))
  assert.equal(changes(), 17)
  await tick(1000)
  receive(sign({ peerId: '0'.repeat(18) + '29' }))
  assert.equal(changes(), 18)
})

test('opaque stops use one optional subscription per existing socket only', async (t) => {
  const { net, sockets, receive, room, tick, open, published } = await setup(t)
  const [s] = sockets
  const subs = (sock) => sock.frames.filter(([op, , f]) => op === 'REQ' && f['#t'])
  const time = Math.floor(Date.now() / 1000)
  const event = finalizeEvent(
    { kind: stopKind, created_at: time, tags: stopTags('a'.repeat(64), time), content: '' },
    generateSecretKey(),
  )
  const raw = JSON.parse(JSON.stringify(event))
  assert.deepEqual(subs(s), [])
  assert(!net.publishStop({ ...event, content: 'private' }))
  assert(!net.publishStop({ ...event, query: 'private' }))
  assert(net.publishStop(event))
  assert.deepEqual(s.frames.at(-1), ['EVENT', raw])
  const notices = []
  const off = net.watchStops((e) => notices.push(e))
  const stop = net.watchStops(() => {})
  assert.equal(subs(s).length, 1)
  const [, sub, filter] = subs(s)[0]
  assert.deepEqual(filter, {
    kinds: [30478],
    '#t': ['openread-stop-v1'],
    since: time - 60,
    limit: 256,
  })
  assert.notEqual(sub, s.sub)
  receive(event)
  receive({ ...event, tags: [] }, sub)
  receive({ ...event, content: 'bad' }, sub)
  receive({ ...event, kind: 0 }, sub)
  receive({ ...event, created_at: time - 60, tags: stopTags('a'.repeat(64), time - 60) }, sub)
  s.onmessage(incoming('EVENT', sub, event, 'x'.repeat(1024)))
  receive(event, sub)
  assert.deepEqual(notices, [raw])
  assert(!net.hasMore())
  stop()
  s.onmessage(incoming('CLOSED', sub, 'busy'))
  await tick(2100)
  assert.equal(subs(s).length, 2)
  assert.equal(sockets.length, 1)
  s.close()
  await tick(3500)
  const next = sockets[1]
  const [, fresh] = subs(next)[0]
  assert.notEqual(fresh, sub)
  next.onmessage(incoming('EVENT', sub, event))
  next.onmessage(incoming('EVENT', fresh, event))
  assert.equal(notices.length, 2)
  off()
  assert.deepEqual(next.frames.at(-1), ['CLOSE', fresh])
  next.onmessage(incoming('EVENT', fresh, event))
  assert.equal(notices.length, 2)
  net.watchStops((e) => notices.push(e))
  await room.leave()
  assert(!net.publishStop(event))
  const sent = published()
  const another = open()
  await another.ready
  await sent
  assert.deepEqual(subs(sockets.at(-1)), [])
  await another.leave()
})

test('idle rotation backs off after the cold slot, a stalled subscription opens another path', async (t) => {
  const { net, tick, sockets, room } = await setup(t, urls)
  t.mock.method(Math, 'random', () => 0.9)
  for (let i = 0; i < 7; i++) await tick(1000)
  const c = sockets.find((s) => s.url === urls[2])
  const hellos = (s) =>
    s.frames.filter(([type, e]) => type === 'EVENT' && JSON.parse(e.content).hello)
  assert.equal(hellos(c).length, 1)
  c.onmessage(incoming('CLOSED', c.sub, 'busy'))
  await tick(1000)
  assert(Object.keys(net.getRelaySockets()).includes(urls[3]))
  await room.leave()
})

test('an explicit empty relay selection cannot fall back to defaults', () => {
  const net = createCommunity()
  for (const urls of [[], null, [null], ['']]) {
    assert.throws(
      () => net.joinRoom({ appId, relayConfig: { urls } }, 'community'),
      /Invalid relay/,
    )
  }
  assert.deepEqual(net.getRelaySockets(), {})
})

test('a signed newcomer has time to dial first, then the responder can repair a lost reply', async (t) => {
  const { sign, receive, tick, dials } = await setup(t)
  receive(sign({ peerId: ids[0], hello: true, nonce: 'or1:' + 'f'.repeat(24) }))
  await tick(1100)
  await tick(1000)
  assert.equal(dials().length, 0)
  await tick(2000)
  await tick(0)
  assert.equal(dials().length, 1)
})

test('a cold search can reach both remaining approved relays before the next rotation', async (t) => {
  const { net, tick, sockets } = await setup(t, urls)
  net.expand(true)
  await tick(0)
  assert.equal(sockets.length, 3)
  await tick(1000)
  assert.equal(sockets.length, 4)
  await tick(1000)
  assert.deepEqual(
    sockets.map((s) => s.url),
    urls,
  )
  net.expand(false)
  await tick(3000)
  assert(sockets.filter((s) => s.readyState === 1).length < 5)
})

test('a return path alone does not consume the one retry for an unmet search', async (t) => {
  const { net, sign, receive, events, tick } = await setup(t)
  net.expand(true)
  const hellos = () => events.filter((e) => JSON.parse(e.content).hello)
  receive(sign({ peerId: ids[0], response: hellos()[0].id }, true))
  await tick(800)
  assert.equal(hellos().length, 1)
  await tick(500)
  assert.equal(hellos().length, 2)
  await tick(3000)
  assert.equal(hellos().length, 2)
})

test('meeting demand cancels the extra hello even with a fresh reply', async (t) => {
  const { net, sign, receive, events, tick } = await setup(t)
  net.expand(true)
  receive(sign({ peerId: ids[0], response: events[0].id }, true))
  await tick(800)
  net.expand(false)
  await tick(1000)
  assert.equal(events.filter((e) => JSON.parse(e.content).hello).length, 1)
})

test('yield the first hello only on a working return path, keeping independent retries', (t) => {
  const random = t.mock.method(Math, 'random', () => 0.1)
  assert(!shouldReply(true, false, 8, 2))
  assert(shouldReply(true, true, 8, 2))
  assert(shouldReply(false, false, 8, 2))
  random.mock.mockImplementation(() => 0.9)
  assert(!shouldReply(true, true, 8, 2))
  assert(!shouldReply(false, false, 8, 8))
  assert(shouldReply(false, false, 8, 2))
})

test('a signed reply from a stalled peer leaves the independent route eligible', async (t) => {
  const { net, sign, receive, events, tick, dials } = await setup(t)
  net.expand(true)
  for (const peerId of ids.slice(0, 2))
    receive(sign({ peerId, response: events[0].id }, true, {}, generateSecretKey()))
  await tick(350)
  await tick(0)
  assert.deepEqual(dials(), [await target(ids[0])])
  await tick(749)
  assert.equal(dials().length, 1)
  await tick(1)
  await tick(0)
  assert.deepEqual(dials(), await Promise.all(ids.slice(0, 2).map(target)))
})

test('only a completed setup without outstanding offers earns the faster search pace', () => {
  assert.equal(demandGap(1, true), demandGap(1, false))
  assert.equal(demandGap(1, false), 320)
  assert(demandGap(2, false) > demandGap(1, false))
  assert(demandGap(0, true) < demandGap(0, false))
  assert(firstCatalogWait > demandGap(0, true))
})

test('a periodic beacon yields to a directed answer arriving just after the first dial slot', async (t) => {
  const { net, sign, receive, events, tick, dials } = await setup(t)
  net.expand(true)
  receive(sign({ peerId: ids[0], hello: false, nonce: 'periodic' }))
  await tick(370)
  await tick(0)
  assert.deepEqual(dials(), [])
  receive(sign({ peerId: ids[1], response: events[0].id }, true, {}, generateSecretKey()))
  await tick(0)
  await tick(0)
  assert.deepEqual(dials(), [await target(ids[1])])
})

test('periodic-only peers still receive a bounded first dial when nobody answers', async (t) => {
  const { net, sign, receive, tick, dials } = await setup(t)
  net.expand(true)
  receive(sign({ peerId: ids[0], hello: false, nonce: 'periodic' }))
  await tick(350)
  await tick(350)
  await tick(0)
  assert.deepEqual(dials(), [await target(ids[0])])
})

test('an unanswered search probes a healed bus without reopening its socket', async (t) => {
  const { net, sign, receive, events, sockets, tick, dials } = await setup(t)
  const hellos = () => events.filter((e) => JSON.parse(e.content).hello)
  net.expand(true)
  for (let i = 0; i < 14; i++) await tick(1000)
  assert.equal(hellos().length, 2)
  await tick(1000)
  assert.equal(hellos().length, 3)
  assert.equal(sockets.length, 1)
  for (let i = 0; i < 29; i++) await tick(1000)
  assert.equal(hellos().length, 3)
  await tick(1000)
  assert.equal(hellos().length, 4)
  receive(sign({ peerId: ids[0], response: hellos().at(-1).id }, true))
  await tick(0)
  await tick(0)
  assert.deepEqual(dials(), [await target(ids[0])])
  net.expand(false)
  for (let i = 0; i < 70; i++) await tick(1000)
  assert.equal(hellos().length, 4)
})

test('a burst preserves two early responder paths outside the idle ring until a listing arrives', async (t) => {
  const { self, net, sign, receive, tick, dials } = await setup(t)
  const ring = neighborIds(self, ids)
  const early = ids.filter((id) => !ring.has(id)).slice(0, 3)
  assert.equal(early.length, 3)
  for (const peerId of [...early, ...ids.filter((id) => !early.includes(id))])
    receive(sign({ peerId, hello: false, nonce: 'periodic' }))
  for (let i = 0; i < 6; i++) await tick(200)
  assert(dials().includes(await target(early[0])))
  net.listed()
  for (let i = 0; i < 80; i++) await tick(100)
  assert(!dials().includes(await target(early[2])))
})

test('a delayed shared beacon stays eligible when later joins filled the sparse ring', async (t) => {
  const { self, sign, receive, tick, dials } = await setup(t)
  const ring = neighborIds(self, ids)
  const prior = ids.find((id) => !ring.has(id))
  for (const peerId of ids)
    if (peerId !== prior) receive(sign({ peerId, hello: true, nonce: 'or1:' + 'f'.repeat(24) }))
  for (let i = 0; i < 52; i++) await tick(100)
  const before = dials().length
  receive(sign({ peerId: prior, hello: false, nonce: 'periodic' }))
  for (let i = 0; i < 12; i++) await tick(100)
  assert.equal(dials()[before], await target(prior))
})

test('periodic legacy routes share the bounded first setup interval', async (t) => {
  const { net, sign, receive, tick, dials } = await setup(t)
  net.expand(true)
  for (const peerId of ids.slice(0, 2)) receive(sign({ peerId, hello: false, nonce: 'periodic' }))
  await tick(700)
  await tick(0)
  assert.equal(dials().length, 1)
  await tick(749)
  await tick(0)
  assert.equal(dials().length, 1)
  await tick(1)
  await tick(0)
  assert.equal(dials().length, 2)
})

test('a lone signed reply yields one legacy inbound slot, then dials if still needed', async (t) => {
  const { net, sign, receive, events, tick, dials } = await setup(t)
  net.expand(true)
  receive(sign({ peerId: ids[0], response: events[0].id }, true))
  await tick(450)
  await tick(0)
  assert.deepEqual(dials(), [])
  await tick(100)
  await tick(0)
  assert.deepEqual(dials(), [await target(ids[0])])
})

test('an incoming setup gets one bounded chance, without withholding directed signals', async (t) => {
  const { net, sign, receive, events, tick, dials, published } = await setup(t)
  net.expand(true)
  receive(sign({ peerId: ids[0], response: events[0].id }, true))
  await tick(450)
  const sent = published()
  receive(sign({ peerId: ids[1] }, true))
  await sent
  await tick(100)
  await tick(0)
  assert.deepEqual(dials(), [await target(ids[1])])
  await tick(firstCatalogWait - 100)
  await tick(0)
  assert.deepEqual(dials(), await Promise.all([ids[1], ids[0]].map(target)))
})
