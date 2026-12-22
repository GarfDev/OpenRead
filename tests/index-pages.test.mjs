import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createIndexPages } from '../apps/web/index-pages.js'
import { createProviderSigner, readProvider } from '../apps/web/provider-records.js'
import { createListingStops } from '../apps/web/listing-stops.js'
import { verifyEvent } from 'nostr-tools/pure'

const digest = (n) => n.toString(16).padStart(64, '0')
const grant = { publish: true, serve: true }
const replica = { cache: true, serve: true }
const bytes = (v) => Buffer.byteLength(JSON.stringify(v))

// JSON copies at the request boundary remove Nostr's private verification flag.
function network(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 2000000000000 })
  t.mock.method(performance, 'now', () => Date.now())
  const nodes = new Map(),
    wire = []
  const copy = (x) => JSON.parse(JSON.stringify(x))
  function node(label, settings = {}, books = 0) {
    const id = label.padStart(20, '0')
    const signer = createProviderSigner(id),
      stops = createListingStops()
    const n = {
      id,
      signer,
      stops,
      config: { ...settings },
      items: new Map(),
      proofs: new Map(),
      actions: {},
      direct: new Map(),
      changes: 0,
    }
    n.add = (number, extra = {}) => {
      const id = digest(number)
      n.items.set(id, { id, name: 'Fixture' + number + '.txt', size: 123, parts: [id], ...extra })
      n.proofs.set(id, signer.sign(id, true))
    }
    for (let i = 1; i <= books; i++) n.add(i)
    nodes.set(id, n)
    const session = {
      makeAction(name, { kind }) {
        assert.equal(kind, 'request')
        const action = (n.actions[name] = {
          onRequest(f) {
            this.answer = f
          },
          onReceive(f) {
            this.allow = f
          },
          async request(req, { target, signal, timeoutMs }) {
            assert(timeoutMs <= 1000)
            signal.throwIfAborted()
            const other = nodes.get(target).actions[name]
            const call = { name, from: id, target, req: copy(req), signal }
            wire.push(call)
            if (!other.allow({ peerId: id, kind: 'request', byteLength: bytes(req) }))
              throw Error('request denied')
            const answer = await other.answer(copy(req), { peerId: id, signal })
            call.reply = copy(answer)
            const raw = n.intercept ? await n.intercept(call) : call.reply
            if (!this.allow({ peerId: target, kind: 'response', byteLength: bytes(raw) }))
              throw Error('response denied')
            return copy(raw)
          },
        })
        return action
      },
    }
    n.pages = createIndexPages({
      session,
      direct: n.direct,
      settings: () => n.config,
      self: () => n.id,
      proof: (id) => n.proofs.get(id),
      signPage: signer.signPage,
      permits: stops.permits,
      snapshot: () => ({ books: [...n.items.values()], extra: [] }),
      changed: () => n.changes++,
      conserving: () => n.limited,
    })
    t.after(() => {
      n.pages.close()
      signer.close()
    })
    return n
  }
  function connect(a, b) {
    for (const [x, y] of [
      [a, b],
      [b, a],
    ]) {
      x.direct.set(y.id, {
        indexPages: 1,
        pageSource: !!y.config.publish,
        pageCache: !!y.config.cache,
        pageServe: !!y.config.serve,
        providerKey: y.signer.key,
        books: y.items,
      })
      x.pages.changed()
    }
  }
  function disconnect(a, b) {
    a.direct.delete(b.id)
    b.direct.delete(a.id)
    a.pages.changed()
    b.pages.changed()
  }
  async function tick(ms = 1001) {
    t.mock.timers.tick(ms)
    await new Promise((resolve) => setImmediate(resolve))
  }
  return { node, connect, disconnect, tick, wire }
}

test('cold selection over a signed page discloses only matches, with no caching or legacy requests', async (t) => {
  const { node, connect, wire, tick } = network(t)
  const a = node('author', grant, 4),
    r = node('reader'),
    old = node('old', grant)
  a.add(5, {
    title: 'Đất nước',
    edition: {
      author: 'Nguyễn Ngọc',
      language: 'vi',
      publisher: 'Văn Học',
      year: 2025,
      isbn: '9780306406157',
    },
  })
  connect(a, r)
  connect(old, r)
  r.direct.get(old.id).indexPages = undefined
  for (const q of ['ĐẤT NƯỚC', 'dat nuoc ngoc van 2025', '0-306-40615-2', digest(5)]) {
    const result = await r.pages.lookup(q)
    assert.equal(result.length, 1)
    const [{ peerId, key, digest: id, event }] = result
    assert.equal(peerId, a.id)
    assert.equal(key, a.signer.key)
    assert.equal(id, digest(5))
    assert.equal(readProvider(event).digest, id)
    const { reply } = wire.at(-1)
    assert.equal(reply[1].kind, 20748)
    assert(verifyEvent({ ...reply[1] }))
    assert.equal(reply[6].length, 1)
    assert(!JSON.stringify(reply).includes('Fixture1.txt'))
  }
  await tick()
  assert.deepEqual(await r.pages.lookup('Ngọc 2024'), [])
  assert(wire.every((m) => m.name === 'indexFind' && m.target === a.id))
  assert.equal(r.changes, 0)
  r.direct.clear()
  assert.deepEqual(await r.pages.lookup(digest(5)), [])
})

test('publisher, mirror storage, selective serving and reader permission are independent', async (t) => {
  const { node, connect, disconnect, wire, tick } = network(t)
  const a = node('a', {}, 1),
    m = node('m', { cache: true }),
    r = node('r')
  connect(a, m)
  connect(r, m)
  await tick()
  assert.equal(wire.length, 0)
  a.config.publish = true
  connect(a, m)
  await tick()
  assert.equal(m.changes, 1)
  disconnect(a, m)
  assert.equal((await m.pages.lookup('Fixture')).length, 1)
  assert.deepEqual(await r.pages.lookup('Fixture'), [])
  m.config.serve = true
  connect(r, m)
  assert.equal((await r.pages.lookup('Fixture'))[0].peerId, a.id)
  m.config.cache = false
  m.pages.changed()
  assert.deepEqual(await r.pages.lookup('Fixture'), [])
  assert.equal(m.changes, 1)
})

test('sync applies a one-row delta only on its exact base, falls back once and suppresses replay', async (t) => {
  const { node, connect, wire, tick, disconnect } = network(t)
  const a = node('a', grant, 3),
    m = node('m', replica),
    r = node('r')
  connect(a, m)
  await tick()
  const first = wire.at(-1).reply
  assert.equal(first[6].length, 3)
  a.add(1, { title: 'Different' })
  a.pages.changed()
  m.pages.changed()
  await tick()
  const second = wire.at(-1).reply
  assert.equal(second[5], first[1].id)
  assert.equal(second[6].length, 1)
  assert.equal(m.changes, 2)
  m.pages.changed()
  await tick()
  assert.equal(wire.at(-1).reply[6].length, 0)
  assert.equal(m.changes, 2)
  a.add(1, { title: 'Newest' })
  a.pages.changed()
  m.pages.changed()
  m.intercept = ({ req, reply }) => {
    if (req[1]) reply[5] = digest(90)
    return reply
  }
  const count = wire.length
  await tick()
  assert.equal(wire.length - count, 2)
  assert.equal(wire.at(-1).req[1], '')
  assert.equal(wire.at(-1).reply[6].length, 3)
  assert.equal(m.changes, 3)
  disconnect(a, m)
  connect(m, r)
  assert.equal((await r.pages.lookup('Newest')).length, 1)
  r.intercept = () => first
  assert.deepEqual(await r.pages.lookup('Fixture'), [])
  assert.equal((await m.pages.lookup('Newest')).length, 1)
})

test('repair survives losing publisher and initial mirror, obeys opaque stops and expiry', async (t) => {
  const { node, connect, disconnect, tick } = network(t)
  const a = node('a', grant, 1),
    b = node('b', replica),
    c = node('c', replica),
    r = node('r')
  connect(a, b)
  await tick()
  disconnect(a, b)
  connect(b, c)
  await tick()
  disconnect(b, c)
  assert.equal(c.changes, 1)
  connect(c, r)
  const [{ event }] = await r.pages.lookup(digest(1))
  const stop = a.signer.stop(event)
  assert(r.stops.notice(stop))
  assert.deepEqual(await r.pages.lookup(digest(1)), [])
  assert(c.stops.notice(stop))
  c.pages.changed()
  const newcomer = node('fresh')
  connect(c, newcomer)
  assert.deepEqual(await newcomer.pages.lookup('Fixture'), [])
  await tick(61000)
  assert.deepEqual(await b.pages.lookup(digest(1)), [])
})

test('mixed editions paginate, at most six hints, a stop never suppresses a different signer', async (t) => {
  const { node, connect, tick, wire } = network(t)
  const a = node('a', grant),
    b = node('b', grant),
    r = node('reader')
  for (let i = 1; i <= 8; i++) a.add(i, { title: 'Dế Mèn', edition: { year: 2010 + i } })
  connect(a, r)
  assert.equal((await r.pages.lookup('de men')).length, 6)
  assert.deepEqual(
    wire.map((x) => x.req[1]),
    [0, 1],
  )
  assert.equal((await r.pages.lookup('Mèn 2018'))[0].digest, digest(8))
  b.add(1, { title: 'Dế Mèn' })
  connect(b, r)
  const old = a.proofs.get(digest(1))
  assert(r.stops.withdraw(readProvider(a.signer.sign(digest(1), false))))
  await tick()
  assert.deepEqual(
    (await r.pages.lookup(digest(1))).map((h) => h.peerId),
    [b.id],
  )
  assert(!r.stops.permits(old, readProvider(old)))
})

test('malformed, tampered, wrong-query and wrong-key pages never replace a good page', async (t) => {
  const { node, connect, tick, wire } = network(t)
  const a = node('a', grant, 1),
    r = node('r')
  connect(a, r)
  assert.equal((await r.pages.lookup('Fixture')).length, 1)
  const signed = structuredClone(wire.at(-1).reply)
  const corruptions = [
    (p) => (p[1].sig = '0'.repeat(128)),
    (p) => p[2]++,
    (p) => p[3]++,
    (p) => (p[4][0] = digest(9)),
    (p) => (p[6][0][0].title = 'Fabricated'),
    (p) => (p[6][0][0].url = 'https://invalid.invalid'),
    (p) => (p[6][0][1] = r.signer.sign(digest(1), true)),
    (p) => (p[6][0][1].sig = 'a'.repeat(128)),
    (p) => p[6].push(...p[6]),
    (p) => (p[6][0][0].name = 'x'.repeat(15000)),
    (p) => (p[6] = [null]),
  ]
  for (const change of corruptions) {
    await tick()
    r.intercept = ({ reply }) => {
      change(reply)
      return reply
    }
    assert.deepEqual(await r.pages.lookup('Fixture'), [])
  }
  r.intercept = () => signed
  assert.deepEqual(await r.pages.lookup('other'), [])
  r.direct.get(a.id).providerKey = r.signer.key
  assert.deepEqual(await r.pages.lookup('Fixture'), [])
  await tick(61000)
  r.direct.get(a.id).providerKey = a.signer.key
  assert.deepEqual(await r.pages.lookup('Fixture'), [])
})

test('stopping while repair is pending, disabling storage and closing never commit late work', async (t) => {
  for (const mode of ['stop', 'off', 'close', 'replace']) {
    const { node, connect, tick } = network(t)
    const a = node('source', grant, 1),
      m = node('mirror', replica)
    connect(a, m)
    let held
    const gate = Promise.withResolvers()
    m.intercept = (call) => {
      held = call
      return gate.promise
    }
    await tick()
    assert(held.reply)
    if (mode === 'stop') m.stops.notice(a.signer.stop(a.proofs.get(digest(1))))
    if (mode === 'off') m.config.cache = false
    if (mode === 'close') m.pages.close()
    if (mode === 'replace') m.direct.set(a.id, { ...m.direct.get(a.id), providerKey: m.signer.key })
    m.pages.changed()
    if (mode === 'off' || mode === 'close') assert(held.signal.aborted)
    gate.resolve(held.reply)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(m.changes, 0)
    a.pages.close()
    m.pages.close()
    t.mock.timers.reset()
    t.mock.restoreAll()
  }
})

test('per-sender and total admission are bounded and replenish; no request is sent on cancellation', async (t) => {
  const { node, connect, tick, wire } = network(t)
  const a = node('author', grant, 1),
    r = node('r')
  connect(a, r)
  const f = a.actions.indexFind
  assert.equal(f.allow({ peerId: r.id, kind: 'request', byteLength: 1025 }), false)
  assert.equal(f.allow({ peerId: r.id, kind: 'response', byteLength: 14337 }), false)
  const ask = (id) => f.answer(['Fixture', 0], { peerId: id })
  for (let i = 0; i < 8; i++) assert(await ask(r.id))
  assert.equal(await ask(r.id), null)
  for (let i = 0; i < 24; i++) {
    const other = node('other' + i)
    connect(a, other)
    assert(await ask(other.id))
  }
  const b = node('b')
  connect(b, a)
  assert.equal(await ask(b.id), null)
  await tick()
  assert(await ask(b.id))
  const ctrl = new AbortController()
  ctrl.abort()
  assert.deepEqual(await r.pages.lookup('Fixture', ctrl.signal), [])
  assert.equal(wire.length, 0)
  for (let i = 0; i < 20; i++) await r.pages.lookup('Fixture')
  assert.equal(wire.length, 6)
  await tick()
  assert.equal((await r.pages.lookup('Fixture')).length, 1)
})

test('a mirror can contribute at most twelve pages and cache eviction leaves room for other sources', async (t) => {
  const { node, connect, disconnect, tick } = network(t)
  const m = node('mirror', replica),
    c = node('cache', { cache: true })
  for (let i = 1; i <= 13; i++) {
    const a = node('author' + i, grant)
    a.add(i)
    connect(a, m)
    await tick()
    disconnect(a, m)
  }
  assert.equal(m.changes, 13)
  connect(m, c)
  for (let i = 1; i <= 13; i++) await tick()
  disconnect(m, c)
  assert.equal(c.changes, 13)
  assert.deepEqual(await c.pages.lookup(digest(1)), [])
  assert.equal((await c.pages.lookup(digest(2))).length, 1)
  for (let i = 14; i <= 34; i++) {
    const a = node('author' + i, grant)
    a.add(i)
    connect(a, c)
    await tick()
    disconnect(a, c)
  }
  assert.equal(c.changes, 34)
  assert.deepEqual(await c.pages.lookup(digest(2)), [])
  for (const i of [3, 13, 34]) assert.equal((await c.pages.lookup(digest(i))).length, 1)
})

test('stop and cancellation while waiting suppress late pages; next independent lookup still works', async (t) => {
  const { node, connect, wire } = network(t)
  const a = node('A', grant, 1),
    r = node('R')
  connect(a, r)
  const held = Promise.withResolvers()
  const ctrl = new AbortController()
  r.intercept = () => held.promise
  const lookup = r.pages.lookup('Fixture', ctrl.signal)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(await r.pages.lookup('Fixture'), [])
  ctrl.abort()
  assert.deepEqual(await lookup, [])
  assert(wire[0].signal.aborted)
  held.resolve(wire[0].reply)
  r.intercept = ({ reply }) => {
    r.stops.notice(a.signer.stop(a.proofs.get(digest(1))))
    r.pages.changed()
    return reply
  }
  assert.deepEqual(await r.pages.lookup('Fixture'), [])
  r.intercept = null
  a.add(1)
  a.pages.changed()
  assert.equal((await r.pages.lookup('Fixture')).length, 1)
})

test('full false-route pages cannot crowd out the third independent signer', async (t) => {
  const { node, connect } = network(t)
  const r = node('reader')
  for (const name of ['A', 'B', 'C']) connect(node(name, grant, 5), r)
  const hits = await r.pages.lookup('Fixture')
  assert.equal(hits.length, 6)
  assert.equal(new Set(hits.map((h) => h.key)).size, 3)
})

test('publication checks the live snapshot even before an announcement timer fires', async (t) => {
  const { node, connect } = network(t)
  const a = node('publisher', grant, 1),
    r = node('reader')
  connect(a, r)
  assert.equal((await r.pages.lookup('Fixture')).length, 1)
  a.items.clear()
  assert.deepEqual(await r.pages.lookup('Fixture'), [])
})

test('no signer or old session is required for safe startup and shutdown', async (t) => {
  const { node, connect, wire } = network(t)
  const r = node('reader'),
    a = node('author', grant, 1)
  connect(a, r)
  a.id = undefined
  assert.deepEqual(await r.pages.lookup('Fixture'), [])
  r.pages.close()
  r.pages.changed()
  assert.deepEqual(await r.pages.lookup('Fixture'), [])
  assert.equal(wire.length, 1)
})

test('a new term can start in the same turn as a canceled page request', async (t) => {
  const { node, connect, wire } = network(t)
  const a = node('author', grant, 2)
  const r = node('reader')
  connect(a, r)
  const ctrl = new AbortController()
  const held = Promise.withResolvers()
  r.intercept = () => held.promise
  const old = r.pages.lookup('fixture1', ctrl.signal)
  await new Promise((resolve) => setImmediate(resolve))
  ctrl.abort()
  r.intercept = null
  const fresh = r.pages.lookup('fixture2')
  held.resolve(wire[0].reply)
  assert.deepEqual(await old, [])
  assert.deepEqual(
    (await fresh).map((h) => h.digest),
    [digest(2)],
  )
  assert.equal(wire.length, 2)
})

test('an unchanged first page can gain a continuation after the next publication', async (t) => {
  const { node, connect, disconnect, wire, tick } = network(t)
  const source = node('a', grant, 5)
  const mirror = node('m', replica)
  connect(source, mirror)
  await tick()
  const first = wire.at(-1).reply
  assert.equal(first[0], 0)
  assert.equal(first[6].length, 5)

  source.add(6)
  source.pages.changed()
  mirror.pages.changed()
  await tick()
  const refresh = wire.at(-1).reply
  assert.equal(refresh[1].id, first[1].id)
  assert.equal(refresh[5], first[1].id)
  assert.deepEqual(refresh[6], [])
  assert.equal(refresh[0], 1)
  assert.equal(mirror.changes, 1)

  await tick()
  const next = wire.at(-1).reply
  assert.equal(next[3], 1)
  assert.equal(next[0], 0)
  assert.equal(next[6][0][0].id, digest(6))
  assert.equal(mirror.changes, 2)
  disconnect(source, mirror)
  const hits = await mirror.pages.lookup(digest(6))
  assert.equal(hits.length, 1)
  assert.equal(hits[0].peerId, source.id)
})

test('a mirror moving an unchanged page after a partition only resends its rows once', async (t) => {
  const { node, connect, disconnect, tick, wire } = network(t)
  const owner = node('owner', grant, 10)
  const mirror = node('mirror', replica)
  const cache = node('cache', { cache: true })
  async function sync(from, to) {
    const start = wire.length
    connect(from, to)
    await tick()
    await tick()
    disconnect(from, to)
    return wire.slice(start).map(({ reply }) => reply)
  }

  await sync(owner, mirror)
  const [, second] = await sync(mirror, cache)
  owner.add(1, { title: 'Vườn mới' })
  const [delta] = await sync(owner, mirror)
  assert.equal(delta[6].length, 1)

  // The updated slot now follows the unchanged slot on the mirror.
  const [moved] = await sync(mirror, cache)
  assert.equal(moved[1].id, second[1].id)
  assert.deepEqual(
    (await cache.pages.lookup('vuon moi')).map((h) => h.digest),
    [digest(1)],
  )
  const [first, last] = await sync(mirror, cache)
  assert.equal(first[5], second[1].id)
  assert.deepEqual([first[6], last[6]], [[], []])
  assert.equal(cache.changes, 3)
})

test('a missing page cannot keep the cursor of its successor', async (t) => {
  const { node, connect, disconnect, tick, wire } = network(t)
  const owner = node('owner', grant, 6)
  const mirror = node('mirror', replica)
  const cache = node('cache', { cache: true })
  connect(owner, mirror)
  await tick()
  await tick()
  disconnect(owner, mirror)
  connect(mirror, cache)
  await tick()
  await tick()
  const second = wire.at(-1).reply
  assert(mirror.stops.notice(owner.signer.stop(owner.proofs.get(digest(1)))))
  mirror.pages.changed()
  for (let i = 0; i < 2; i++) {
    cache.pages.changed()
    await tick()
  }
  assert.equal(wire.at(-1).reply[5], second[1].id)
  assert.deepEqual(wire.at(-1).reply[6], [])
  assert.equal(cache.changes, 2)
})

test('shared cache rotates across four full catalogs and keeps 32 pages after disconnection', async (t) => {
  const { node, connect, disconnect, tick, wire } = network(t)
  const cache = node('cache', { cache: true })
  const sources = ['Vườn', 'Orchard', '果樹園', 'بستان'].map((title, i) => {
    const owner = node('owner' + i, { publish: true })
    for (let j = 1; j <= 50; j++) owner.add(i * 50 + j, { title })
    connect(owner, cache)
    return owner
  })
  for (let i = 0; i < 20; i++) await tick(350)
  for (const owner of sources) disconnect(owner, cache)
  assert.equal(cache.changes, 40)
  const retained = []
  for (const owner of sources) {
    const ids = [...owner.items.keys()]
    const found = []
    for (const id of ids) {
      const [hint] = await cache.pages.lookup(id)
      if (hint) {
        assert.equal(hint.key, owner.signer.key)
        found.push(hint.digest)
      }
    }
    assert.deepEqual(found, ids.slice(10))
    retained.push(found.length)
  }
  assert.equal(wire.length, 40)
  const total = wire.reduce((n, call) => n + bytes(call.req) + bytes(call.reply), 0)
  t.diagnostic(JSON.stringify({ retained, total }))
})

test('a refreshed direct title retires its old hint before delta sync, leaving other issuers live', async (t) => {
  const { node, connect, disconnect, tick, wire } = network(t)
  const a = node('a', grant),
    b = node('b', grant),
    m = node('m', replica),
    r = node('r')
  a.add(1, { title: 'Orchard' })
  b.add(1, { title: 'Orchard' })
  connect(a, m)
  connect(b, m)
  connect(m, r)
  await tick()
  assert.equal((await r.pages.lookup('orchard')).length, 2)
  const prior = wire.find((call) => call.name === 'indexSync' && call.target === a.id).reply[1].id
  a.add(1, { title: 'Garden' })
  m.pages.changed()
  disconnect(a, m)
  assert.deepEqual(
    (await r.pages.lookup('orchard')).map((x) => x.peerId),
    [b.id],
  )
  connect(a, m)
  await tick()
  const next = wire.findLast((call) => call.name === 'indexSync' && call.target === a.id)
  assert.equal(next.req[1], prior)
  assert.equal((await r.pages.lookup('garden'))[0].peerId, a.id)
})

test('low resource mode bounds page work and trims an existing cache without granting rights', async (t) => {
  const { node, connect, disconnect, tick, wire } = network(t)
  const m = node('m', { cache: true })
  const a = node('a', grant, 50)
  const b = node('b', grant)
  for (let j = 51; j <= 100; j++) b.add(j)
  connect(a, m)
  connect(b, m)
  for (let i = 0; i < 10; i++) await tick(350)
  assert.equal(m.changes, 20)
  m.limited = true
  m.pages.changed()
  const count = wire.length
  await tick(350)
  assert.equal(wire.length - count, 1)
  disconnect(a, m)
  disconnect(b, m)
  let retained = 0
  for (let j = 1; j <= 100; j++) retained += (await m.pages.lookup(digest(j))).length
  assert.equal(retained, 16 * 5)
  const r = node('r')
  connect(m, r)
  assert.deepEqual(await r.pages.lookup('Fixture'), [])
})

test('partitioned caches, reader restart, delayed withdrawal and expiry preserve the other issuer', async (t) => {
  const { node, connect, disconnect, tick } = network(t)
  const a = node('origin', grant, 1),
    b = node('other', grant, 1)
  const left = node('left', replica),
    right = node('right', replica)
  for (const mirror of [left, right]) {
    connect(a, mirror)
    connect(b, mirror)
  }
  await tick(500)
  const original = a.proofs.get(digest(1))
  for (const mirror of [left, right]) {
    disconnect(a, mirror)
    disconnect(b, mirror)
  }
  const stop = a.signer.stop(original)
  a.items.clear()
  a.proofs.clear()
  const issuers = async (m) => (await m.pages.lookup(digest(1))).map((h) => h.peerId).sort()
  const both = [a.id, b.id].sort()
  assert.deepEqual(await issuers(left), both)
  await tick(15000)
  const restart = node('newcomer')
  connect(left, restart)
  assert.deepEqual(await issuers(restart), both)
  assert(left.stops.notice(stop))
  left.pages.changed()
  await tick(500)
  assert.deepEqual(await issuers(restart), [b.id])
  assert.deepEqual(await issuers(right), both)
  b.add(1)
  for (const mirror of [left, right]) connect(b, mirror)
  await tick(1000)
  for (const mirror of [left, right]) disconnect(b, mirror)
  await tick(42999)
  assert.deepEqual(await issuers(right), both)
  await tick(1)
  assert.deepEqual(await issuers(right), [b.id])
  connect(a, right)
  const fresh = node('after')
  connect(right, fresh)
  await tick()
  assert.deepEqual(await issuers(fresh), [b.id])
  assert.deepEqual(await issuers(left), [b.id])
})

test('the room reduces its aggregate page work in conservation mode and resets on recovery', async (t) => {
  const { node, connect, tick } = network(t)
  const m = node('cache', replica)
  const ids = Array.from({ length: 4 }, (_, i) => {
    const p = node('visitor' + i)
    connect(m, p)
    return p.id
  })
  function accepted() {
    let n = 0
    for (const id of ids)
      for (let i = 0; i < 12; i++)
        if (m.actions.indexSync.allow({ peerId: id, kind: 'request', byteLength: 6 })) n++
    return n
  }
  m.limited = true
  assert.equal(accepted(), 24)
  m.limited = false
  await tick()
  assert.equal(accepted(), 48)
})

test('portable full, inserted and removed index rows reconcile with the browser cache', async (t) => {
  const { readFileSync } = await import('node:fs')
  const { peer, full, add, drop } = JSON.parse(
    readFileSync(new URL('../protocol/vectors/index-pages.json', import.meta.url)),
  )
  const { node, connect, tick } = network(t)
  const a = node(peer, grant)
  const mirror = node('cache', { cache: true })
  connect(a, mirror)
  const origin = mirror.direct.get(a.id)
  origin.providerKey = full[1].pubkey
  const first = full[6][0][0],
    second = add[6][0][0]
  let prior = ''
  for (const response of [full, add, drop]) {
    if (response === full) a.items.set(first.id, first)
    if (response === add) a.items.set(second.id, second)
    if (response === drop) a.items.delete(first.id)
    const before = mirror.changes
    mirror.intercept = ({ req }) => {
      assert.deepEqual(req, [0, prior])
      return structuredClone(response)
    }
    mirror.pages.changed()
    await tick()
    assert.equal(mirror.changes, before + 1)
    prior = response[1].id
    for (const book of [first, second])
      assert.equal((await mirror.pages.lookup(book.id)).length, Number(a.items.has(book.id)))
  }
})
