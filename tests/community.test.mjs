// Exercise the real Trystero strategy with signed events and no network.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { hashTopic } from '@trystero-p2p/core'
import { finalizeEvent, generateSecretKey, verifyEvent } from 'nostr-tools/pure'
import { createCommunity } from '../src/community.js'
import { neighborIds } from '../src/neighbors.js'

const appId = 'openread-p2p-v3'
const url = 'ws://127.0.0.1:8137'
const roomPath = JSON.stringify(['Trystero', appId, 'community'])
const root = await hashTopic(roomPath)
const target = (peerId) => hashTopic(JSON.stringify([roomPath, peerId]))
const ids = Array.from({ length: 12 }, (_, i) => String(i).padStart(20, '0'))

async function setup(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1700000000000 })
  const events = []
  const listeners = []
  const published = () => new Promise((resolve) => listeners.push(resolve))
  const sockets = []
  const original = globalThis.WebSocket
  globalThis.WebSocket = class {
    constructor(endpoint) {
      this.url = endpoint
      this.readyState = 1
      sockets.push(this)
      queueMicrotask(() => this.onopen?.())
    }
    send(data) {
      const [op, body, filter] = JSON.parse(data)
      if (op === 'REQ') Object.assign(this, { sub: body, filter })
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
  const open = () => net.joinRoom({ appId, relayConfig: { urls: [url] } }, 'community')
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
  assert.deepEqual(Object.keys(net.getRelaySockets()), [url])
  assert.deepEqual(sock.filter['#x'], [root, await target(self)])
  assert.equal(sock.filter.kinds[0], 24112)
  assert(verifyEvent(events[0]))
  const secret = generateSecretKey()
  const sign = (msg, direct = false, extra = {}) =>
    finalizeEvent(
      {
        kind: sock.filter.kinds[Number(direct)],
        tags: [['x', sock.filter['#x'][Number(direct)]]],
        created_at: Math.floor(Date.now() / 1000),
        content: JSON.stringify(msg),
        ...extra,
      },
      secret,
    )
  const receive = (event, sub = sock.sub) =>
    sock.onmessage({ data: JSON.stringify(['EVENT', sub, event]) })
  const dials = () => events.filter((e) => e.tags[0][1] !== root).map((e) => e.tags[0][1])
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
