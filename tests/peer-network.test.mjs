import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPeerNetwork } from '../apps/web/peer-network.js'
import { Catalog } from '../apps/web/catalog.js'
import {
  bookMeta,
  makeTransfer,
  receive,
  MAX_CATALOG_BYTES,
  REQUEST_TIMEOUT_MS,
} from '../apps/web/swarm.js'

const file = new File(['OpenRead test'], 'Test.txt')
const book = await bookMeta(file)
const peer = { peerId: 'a' }
function fakeRoom() {
  const actions = {}
  return {
    actions,
    ready: Promise.resolve(),
    leave: async () => {},
    onPeerJoin(fn) {
      this.join = fn
    },
    onPeerLeave(fn) {
      this.drop = fn
    },
    onError(fn) {
      this.error = fn
    },
    makeAction(name) {
      const action = {
        onReceive(fn) {
          this.allow = fn
        },
        onMessage(fn) {
          this.message = fn
        },
        onRequest(fn) {
          this.respond = fn
        },
        async send(data, options) {
          this.sent = { data, options }
        },
      }
      actions[name] = action
      return action
    },
  }
}
function setup(sockets = {}, wanted = '', online = () => true, pacedUploads) {
  const catalog = new Catalog()
  const rooms = []
  const rtc = createPeerNetwork({
    joinRoom() {
      const room = fakeRoom()
      rooms.push(room)
      return room
    },
    getRelaySockets: () => sockets,
    online,
    pacedUploads,
    onSource: (id, source) => catalog.updateSource(id, source),
    onChange: () => {},
    onSendError: assert.fail,
    snapshot: () => catalog.announcement(wanted),
    readPiece: (req) => catalog.readPiece(req),
  })
  return { rtc, catalog, rooms }
}

test('a WebRTC source satisfies the scheduler directly with target, deadline and cancellation', async () => {
  const { rtc, catalog, rooms } = setup()
  await rtc.connect()
  const [room] = rooms
  room.join(peer)
  const { catalog: list, piece } = room.actions
  assert.deepEqual(list.sent, {
    data: {
      books: [],
      items: [],
      wanted: '',
      largeFiles: true,
      volunteer: true,
      upp: 1,
      indexVersion: 1,
      textVersion: 1,
    },
    options: { target: peer.peerId },
  })
  assert(!list.allow({ byteLength: MAX_CATALOG_BYTES + 1 }))
  list.message({ books: [book] }, peer)
  const job = makeTransfer(book, false)
  let request
  piece.request = async (data, options) => {
    request = { data, options }
    return new Uint8Array(await file.arrayBuffer())
  }
  await receive(job, { peers: catalog.sources, progress: () => {} })
  assert.deepEqual(request, {
    data: { id: book.id, index: 0 },
    options: { target: 'a', timeoutMs: REQUEST_TIMEOUT_MS, signal: job.controller.signal },
  })
  assert.deepEqual(job.bytes, new Uint8Array(await file.arrayBuffer()))
  rtc.disconnect()
})

test('reconnecting waits for leave and ignores stale room events even for a reused peer ID', async () => {
  const { rtc, catalog, rooms } = setup()
  catalog.updateSource('host:site', { books: new Map() })
  await rtc.connect()
  const [old] = rooms
  const leave = Promise.withResolvers()
  old.leave = () => leave.promise
  old.join(peer)
  rtc.disconnect()
  assert.deepEqual([...catalog.sources.keys()], ['host:site'])
  const reconnect = Promise.all([rtc.connect(), rtc.connect()])
  assert.equal(rooms.length, 1)
  leave.resolve()
  await reconnect
  assert.equal(rooms.length, 2)
  const current = rooms[1]
  current.join(peer)
  current.actions.catalog.message({ books: [book] }, peer)
  old.actions.catalog.message({ books: [] }, peer)
  old.drop(peer)
  old.error({ code: 'relay-failed' })
  await assert.rejects(old.actions.piece.respond({ id: book.id, index: 0 }), /closed/)
  assert(catalog.sources.get('peer:a').books.has(book.id))
  assert.equal(rtc.pollStatus().direct, 1)
  rtc.disconnect()
})

test('an upload in progress cannot reply through a closed room', async () => {
  const { rtc, catalog, rooms } = setup()
  catalog.addVerified(book, file, { share: true })
  await rtc.connect()
  rooms[0].join(peer)
  const reply = rooms[0].actions.piece.respond({ id: book.id, index: 0 })
  rtc.disconnect()
  await assert.rejects(reply, /closed/)
})

test('send large manifests only to capable peers and keep small books visible to legacy clients', async () => {
  const { rtc, catalog, rooms } = setup()
  catalog.addVerified(book, file, { share: true })
  const large = {
    name: 'scan.pdf',
    size: 250 * 1024 * 1024,
    id: 'a'.repeat(64),
    parts: Array(1000).fill('b'.repeat(64)),
  }
  catalog.addVerified(large, file, { share: true })
  await rtc.connect()
  const [room] = rooms
  room.join(peer)
  const list = room.actions.catalog
  assert.deepEqual(
    list.sent.data.items.map((b) => b.id),
    [book.id, large.id],
  )
  assert(!JSON.stringify(list.sent).includes('parts'))
  assert.deepEqual(await room.actions.manifest.respond(large.id), large)
  list.message({ books: [], largeFiles: true }, peer)
  assert.deepEqual(list.sent.data.books, [book, large])
  room.join({ peerId: 'legacy' })
  list.message({ books: [] }, { peerId: 'legacy' })
  catalog.setSharing(large.id, false)
  await assert.rejects(room.actions.manifest.respond(large.id), /withdrawn/)
  assert.deepEqual(list.sent.data.books, [book])
  rtc.disconnect()
})

test('discovery defaults on, respects opt-out and never forwards a query or a private book', async () => {
  const { rtc, catalog, rooms } = setup()
  catalog.addVerified(book, file)
  await rtc.connect()
  const [room] = rooms
  room.join(peer)
  const { find, intro, catalog: list } = room.actions
  assert(!find.allow({ kind: 'request', byteLength: 1537 }))
  assert(!find.allow({ kind: 'response', byteLength: 32769 }))
  assert(!intro.allow({ kind: 'request', byteLength: 257 }))
  assert.equal(rtc.volunteering, true)
  rtc.setVolunteer(false)
  const request = { query: 'test', leaf: true }
  assert.deepEqual(await find.respond(request, peer), [])
  await assert.rejects(intro.respond({ id: book.id, leaf: true }, peer))
  rtc.setVolunteer(true)
  assert(list.sent.data.volunteer)
  assert.deepEqual(await find.respond(request, peer), [])
  await assert.rejects(intro.respond({ id: book.id, leaf: true }, peer))
  catalog.setSharing(book.id, true)
  const calls = []
  find.request = async (data, { target }) => {
    calls.push({ data, target })
    return []
  }
  for (const peerId of ['b', 'c', 'd', 'e', 'f']) {
    room.join({ peerId })
    list.message({ items: [], volunteer: peerId !== 'c' }, { peerId })
  }
  const hits = await find.respond(request, { peerId: 'b' })
  assert.equal(hits.length, 1)
  assert.equal(hits[0].parts, undefined)
  assert.equal(calls.length, 0)
  const indexed = { items: [book], volunteer: true, indexVersion: 1, shards: '1'.repeat(64) }
  list.message(indexed, { peerId: 'b' })
  const search = (peerId) => find.respond({ ...request, leaf: false }, { peerId })
  assert.equal((await search('d'))[0].id, book.id)
  assert.equal(calls.length, 0)
  assert.deepEqual(await search('d'), [])
  list.message({ ...indexed, items: [] }, { peerId: 'b' })
  assert.deepEqual(await search('e'), [])
  list.message(indexed, { peerId: 'b' })
  room.drop({ peerId: 'b' })
  assert.deepEqual(await search('f'), [])
  rtc.setVolunteer(false)
  assert.deepEqual(await find.respond(request, { peerId: 'c' }), [])
  rtc.disconnect()
})

test('routing skips empty slots and uses a later replica when a holder disconnects', async () => {
  const { rtc, rooms } = setup()
  await rtc.connect()
  const [room] = rooms
  const { find, routing, catalog: list } = room.actions
  const asked = []
  find.request = async (_, { target }) => {
    asked.push(target)
    return [book]
  }
  for (const peerId of ['a', 'b', 'c', 'd', 'e']) {
    room.join({ peerId })
    list.message({ items: [], volunteer: true, indexVersion: 1 }, { peerId })
    routing.message(new Uint8Array(1024).fill(peerId >= 'd' ? 255 : 0), { peerId })
  }
  const query = () => rtc.discovery.search('test', new AbortController().signal)
  assert.equal(await query(), 1)
  assert.deepEqual(asked, ['d', 'e'])
  room.drop({ peerId: 'd' })
  asked.length = 0
  assert.equal(await query(), 1)
  assert.deepEqual(asked, ['e'])
  rtc.disconnect()
})

test('relay rows show observed acknowledgements and reset on reconnect', async () => {
  const url = 'wss://relay.example:8443/room?private=1'
  const socket = Object.assign(new EventTarget(), { readyState: 1 })
  const sockets = { [url]: socket }
  const { rtc } = setup(sockets)
  await rtc.connect()
  const row = () => rtc.pollStatus().relayList[0]
  assert.deepEqual(row(), {
    host: 'relay.example:8443',
    connected: true,
    read: false,
    write: false,
  })
  const reply = (...args) =>
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(args) }))
  reply('EOSE', 'sub')
  assert(row().read && !row().write)
  reply('OK', 'id', true, '')
  assert(row().write)
  reply('OK', 'id', false, 'duplicate: seen')
  assert(row().write)
  reply('OK', 'id', false, 'restricted: rejected')
  assert(!row().write)
  socket.readyState = 3
  assert(!row().connected)
  assert.equal(rtc.pollStatus().relays, 0)
  sockets[url] = Object.assign(new EventTarget(), { readyState: 1 })
  assert(!row().read && !row().write)
  rtc.disconnect()
  assert.deepEqual(rtc.pollStatus().relayList, [])
})

async function routed(t, masks, wanted) {
  const { rtc, rooms, catalog } = setup({}, wanted)
  await rtc.connect()
  t.after(() => rtc.disconnect())
  const [room] = rooms
  const { routing, find, catalog: list } = room.actions
  for (const [peerId, mask] of Object.entries(masks)) {
    room.join({ peerId })
    list.message(
      { items: [], volunteer: mask !== 'off', indexVersion: mask === 'legacy' ? undefined : 1 },
      { peerId },
    )
    if (typeof mask === 'boolean')
      routing.message(new Uint8Array(1024).fill(mask ? 255 : 0), { peerId })
  }
  const controller = new AbortController()
  const asked = []
  const discovery = rtc.discovery
  const search = () => discovery.search('test', controller.signal)
  function reply(fn) {
    find.request = async (data, options) => {
      asked.push(options.target)
      assert.equal(data.leaf, false)
      assert.equal(options.signal, controller.signal)
      return fn(options, data.query)
    }
  }
  return { rtc, room, catalog, discovery, controller, asked, search, reply }
}

test('continue in waves after a stale negative mask after invalid and failed positive routes', async (t) => {
  const { asked, reply, search, catalog } = await routed(t, {
    old: false,
    a: true,
    b: true,
    other: false,
  })
  let clock = 0
  t.mock.method(performance, 'now', () => clock)
  const timeouts = []
  reply(async ({ target, timeoutMs }) => {
    timeouts.push(timeoutMs)
    if (target === 'a') throw Error('gone')
    if (target === 'b') {
      clock += 1600
      return [{ ...book, size: -1 }]
    }
    return [book]
  })
  assert.equal(await search(), 1)
  assert.deepEqual(asked, ['a', 'b', 'old', 'other'])
  assert.deepEqual(timeouts, [4000, 4000, 4000, 4000])
  assert.ok(catalog.sources.get('discovery').books.has(book.id))
})

test('stop after valid legacy or unknown hits before disclosing to negative routes', async (t) => {
  const { asked, reply, search, catalog } = await routed(t, {
    private: 'off',
    a: 'legacy',
    b: 'unknown',
    c: false,
    d: false,
  })
  const books = Array.from({ length: 21 }, (_, i) => ({
    ...book,
    id: i.toString(16).padStart(64, '0'),
  }))
  reply(({ target }) =>
    target === 'a' ? books : target === 'b' ? books.slice(0, 10) : books.slice(1),
  )
  assert.equal(await search(), 10)
  assert.deepEqual(asked, ['a', 'b'])
  assert.ok(!catalog.sources.get('discovery').books.has(books[20].id))
})

test('all-positive routing retains three choices, rejects unrelated answers and late opt-outs', async (t) => {
  const { room, asked, reply, search } = await routed(t, { a: true, b: true, c: true, d: true })
  reply(({ target }) => {
    if (target === 'a') room.drop({ peerId: target })
    if (target === 'b')
      room.actions.catalog.message({ items: [], volunteer: false }, { peerId: target })
    return target === 'c' ? [{ ...book, name: 'other.txt' }] : [book]
  })
  assert.equal(await search(), 1)
  assert.deepEqual(asked, ['a', 'b', 'c', 'd'])
})

test('recheck volunteers between waves and ignore a withdrawn hit or directly visible duplicate', async (t) => {
  const { room, asked, reply, search } = await routed(t, {
    a: true,
    b: true,
    c: false,
    d: 'legacy',
    e: 'off',
  })
  room.actions.catalog.message({ items: [book] }, { peerId: 'e' })
  reply(({ target }) => {
    if (target === 'a') {
      room.drop({ peerId: 'a' })
      room.actions.catalog.message({ items: [] }, { peerId: 'c' })
    }
    return target === 'b' ? [book] : [{ ...book, id: 'c'.repeat(64) }]
  })
  assert.equal(await search(), 1)
  assert.deepEqual(asked, ['a', 'b', 'd'])
})

test('a canceled search or closed session never sends the fallback or publishes a result', async (t) => {
  for (const mode of ['abort', 'close']) {
    const { asked, reply, search, controller, rtc, catalog } = await routed(t, {
      a: true,
      b: 'legacy',
    })
    const pending = Promise.withResolvers()
    reply(() => pending.promise)
    const result = search()
    if (mode === 'abort') controller.abort()
    else rtc.disconnect()
    pending.resolve([])
    assert.equal(await result, undefined)
    assert.deepEqual(asked, ['a'])
    assert.ok(!catalog.sources.has('discovery'))
    await search()
    assert.deepEqual(asked, ['a'])
  }
})

test('digest recovery ignores filename bait and uses the exact id via fallback', async (t) => {
  const { asked, reply, controller, discovery, catalog } = await routed(
    t,
    { a: true, b: false },
    book.id,
  )
  reply(({ target }, query) => {
    assert.equal(query, book.id)
    return target === 'a' ? [{ ...book, name: book.id + '.txt', id: 'd'.repeat(64) }] : [book]
  })
  await discovery.recover(book.id, controller.signal)
  assert.deepEqual(asked, ['a', 'b'])
  assert.ok(catalog.sources.get('discovery').books.has(book.id))
})

test('the third advertised route stays ahead of earlier negatives, then legacy takes priority on a miss', async (t) => {
  const { room, asked, reply, search } = await routed(t, {
    a: false,
    b: 'legacy',
    f: true,
    g: true,
    h: true,
  })
  reply(({ target }) => (target === 'h' || target === 'b' ? [book] : []))
  assert.equal(await search(), 1)
  assert.deepEqual(asked, ['f', 'g', 'h'])
  room.drop({ peerId: 'h' })
  asked.length = 0
  assert.equal(await search(), 1)
  // Parallel cooldown timers can wake in either order. Both positives must precede legacy.
  assert.deepEqual(asked.slice(0, 2).sort(), ['f', 'g'])
  assert.deepEqual(asked.slice(2), ['b'])
})

test('cover every eligible volunteer on misses and stop before a later wave on a hit', async (t) => {
  const masks = Object.fromEntries(Array.from({ length: 42 }, (_, i) => ['p' + i, true]))
  const { asked, reply, search } = await routed(t, masks)
  let active = 0,
    peak = 0
  reply(async ({ target }) => {
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    return target === 'p37' ? [book] : []
  })
  assert.equal(await search(), 1)
  assert.deepEqual(asked, Object.keys(masks).slice(0, 39))
  assert.equal(peak, 3)
  asked.length = 0
  reply(() => [])
  assert.equal(await search(), 0)
  for (let start = 0; start < asked.length; start += 3)
    assert.deepEqual(
      asked.slice(start, start + 3).sort(),
      Object.keys(masks)
        .slice(start, start + 3)
        .sort(),
    )
  assert.equal(asked.length, Object.keys(masks).length)
})

test('Search more merges every bounded volunteer reply and retains alternate live sources', async (t) => {
  const { room, asked, reply, controller, discovery, catalog } = await routed(t, {
    a: true,
    b: true,
    c: true,
    d: 'legacy',
    e: false,
    f: false,
  })
  const page = (n) =>
    Array.from({ length: 20 }, (_, i) => ({
      ...book,
      id: (20 * n + i).toString(16).padStart(64, '0'),
      name: 'Test ' + (20 * n + i) + '.txt',
    }))
  reply(({ target }) => page({ a: 0, b: 1, c: 0, d: 2, e: 3, f: 4 }[target]))
  const run = (mode = 'resume') => discovery.search('test', controller.signal, mode)
  assert.equal(await run(), 40)
  assert.equal(discovery.hasMore(), true)
  assert.equal(await run(), 40)
  assert.deepEqual(asked, ['a', 'b', 'c'])
  assert.equal(await run('more'), 60)
  assert.equal(catalog.sources.get('discovery').books.size, 60)
  room.drop({ peerId: 'a' })
  assert.equal(await run(), 60)
  room.actions.catalog.message({ items: [], volunteer: false }, { peerId: 'b' })
  assert.equal(await run(), 40)
  assert.ok(catalog.sources.get('discovery').books.has(page(0)[0].id))
  assert.ok(!catalog.sources.get('discovery').books.has(page(1)[0].id))
  assert.equal(await run('more'), 80)
  assert.equal(discovery.hasMore(), false)
  assert.equal(await run('more'), 80)
  assert.deepEqual(asked, ['a', 'b', 'c', 'd', 'e', 'f'])
})

test('losing the last volunteer hit resumes unseen routes and cancellation blocks late Search more replies', async (t) => {
  const { room, asked, reply, controller, discovery, catalog } = await routed(t, {
    a: true,
    b: 'legacy',
    c: false,
    d: false,
  })
  const run = (mode = 'resume') => discovery.search('test', controller.signal, mode)
  reply(() => [book])
  assert.equal(await run(), 1)
  room.drop({ peerId: 'a' })
  assert.equal(await run(), 1)
  assert.deepEqual(asked, ['a', 'b'])
  const wait = Promise.withResolvers()
  reply(() => wait.promise)
  const pending = run('more')
  controller.abort()
  wait.resolve([{ ...book, id: 'd'.repeat(64) }])
  assert.equal(await pending, undefined)
  assert.deepEqual([...catalog.sources.get('discovery').books.keys()], [book.id])
  assert.equal(discovery.hasMore(), false)
  assert.deepEqual(asked, ['a', 'b', 'c', 'd'])
})

test('withdrawal during Search more removes only the departed route and rejects a late reply after rejoining', async (t) => {
  const { room, reply, discovery, controller, catalog } = await routed(t, {
    a: 'legacy',
    b: 'legacy',
    c: 'legacy',
    d: 'legacy',
  })
  const run = (mode) => discovery.search('test', controller.signal, mode)
  reply(({ target }) => (target === 'a' ? [book] : []))
  assert.equal(await run('resume'), 1)
  const pending = Promise.withResolvers()
  reply(() => pending.promise)
  const more = run('more')
  const list = room.actions.catalog
  list.message({ items: [], volunteer: false }, { peerId: 'a' })
  assert.ok(!catalog.sources.has('discovery'))
  list.message({ items: [], volunteer: false }, { peerId: 'd' })
  list.message({ items: [], volunteer: true }, { peerId: 'd' })
  pending.resolve([book])
  assert.equal(await more, 0)
  assert.ok(!catalog.sources.has('discovery'))
  assert.ok(discovery.hasMore())
})

test('a direct digest hit skips legacy disclosure until explicit continuation', async () => {
  const { rtc, rooms } = setup()
  await rtc.connect()
  const room = rooms[0]
  room.join(peer)
  const { catalog, find } = room.actions
  catalog.message({ items: [book], volunteer: true }, peer)
  let calls = 0
  find.request = async () => {
    calls++
    return []
  }
  const { signal } = new AbortController()
  await rtc.discovery.search(book.id, signal, 'resume')
  assert.equal(calls, 0)
  await rtc.discovery.search(book.id, signal, 'more')
  assert.equal(calls, 1)
  rtc.disconnect()
})

test('ask a text holder for one folded term and continue beyond the first page only on demand', async (t) => {
  const { rtc, rooms, catalog } = setup()
  await rtc.connect()
  t.after(() => rtc.disconnect())
  const room = rooms[0]
  const { catalog: list, textRouting, textFind, find } = room.actions
  room.join(peer)
  list.message({ items: [], volunteer: true, indexVersion: 1, textVersion: 1 }, peer)
  textRouting.message(new Uint8Array(1024).fill(255), peer)
  const editions = Array.from({ length: 28 }, (_, i) => ({
    ...book,
    title: 'Truyện Kiều',
    edition: { author: i % 2 ? 'Nguyễn Du' : 'Tác giả khác' },
    id: i.toString(16).padStart(64, '0'),
  }))
  const requests = []
  find.request = assert.fail
  textFind.request = async (args) => {
    requests.push(args)
    if (!args.after) return { items: editions.slice(0, 20), after: editions[19].id }
    return { items: editions.slice(20), after: '' }
  }
  const { signal } = new AbortController()
  const query = (mode) => rtc.discovery.search('kieu Nguyễn', signal, mode)
  assert.equal(await query('new'), 10)
  assert(rtc.discovery.hasMore())
  assert.equal(await query('resume'), 10)
  assert.deepEqual(requests, [{ term: 'nguyen', after: '' }])
  assert.equal(await query('more'), 14)
  assert.deepEqual(requests[1], { term: 'nguyen', after: editions[19].id })
  assert(!rtc.discovery.hasMore())
  assert.equal(catalog.sources.get('discovery').books.size, 14)
  list.message({ items: [], volunteer: false }, peer)
  assert(!catalog.sources.has('discovery'))
})

test('an unassigned volunteer summary remains searchable until withdrawal', async (t) => {
  const { rtc, rooms } = setup()
  await rtc.connect()
  t.after(() => rtc.disconnect())
  const room = rooms[0]
  const { catalog: list, textFind } = room.actions
  room.join(peer)
  const source = { peerId: 'source' }
  room.join(source)
  const state = { volunteer: true, indexVersion: 1, textVersion: 1, textShards: '0'.repeat(64) }
  list.message({ ...state, items: [{ ...book, title: 'Đường dài' }] }, source)
  const request = { term: 'duong', after: '' }
  assert.equal(await textFind.respond({ ...request, after: 'http://invalid' }, peer), null)
  assert.equal((await textFind.respond(request, peer)).items[0].id, book.id)
  list.message({ ...state, items: [] }, source)
  const next = { peerId: 'next' }
  room.join(next)
  assert.deepEqual((await textFind.respond(request, next)).items, [])
  rtc.setVolunteer(false)
  assert.equal(await textFind.respond(request, peer), null)
})

test('the first routing hints preserve pending and accepted volunteer hits', async (t) => {
  const { room, discovery, controller, catalog } = await routed(t, { a: 'unknown' })
  const { catalog: list, textRouting, textFind, routing } = room.actions
  list.message({ items: [], volunteer: true, indexVersion: 1, textVersion: 1 }, peer)
  let calls = 0
  textFind.request = async () => {
    calls++
    return { items: [book], after: '' }
  }
  const run = () => discovery.search('test', controller.signal, 'resume')
  const first = run()
  routing.message(new Uint8Array(1024), peer)
  assert.equal(await first, 1)
  textRouting.message(new Uint8Array(1024), peer)
  assert.equal(await run(), 1)
  assert.equal(calls, 1)
  assert(catalog.sources.get('discovery').books.has(book.id))
  assert(!discovery.hasMore())
  textRouting.message(new Uint8Array(1024).fill(1), peer)
  assert(discovery.hasMore())
  const again = run()
  list.message({ items: [], volunteer: false }, peer)
  assert.equal(await again, 0)
  assert.equal(calls, 1)
  assert(!catalog.sources.has('discovery'))
})

test('a changed routing mask respects the same peer search budget', async (t) => {
  const { room, discovery, controller, reply } = await routed(t, { a: true })
  const run = () => discovery.search('test', controller.signal, 'resume')
  const times = []
  reply(() => {
    times.push(performance.now())
    return times.length === 1 ? [] : [book]
  })
  assert.equal(await run(), 0)
  room.actions.routing.message(new Uint8Array(1024), peer)
  assert.equal(await run(), 1)
  assert.equal(times.length, 2)
  assert(times[1] - times[0] >= 300)
})

test('a positive first hint after a miss retries once for the same volunteer', async (t) => {
  const { room, discovery, reply, asked, controller } = await routed(t, { a: 'unknown' })
  const run = () => discovery.search('test', controller.signal, 'resume')
  reply(() => (asked.length === 1 ? [] : [book]))
  assert.equal(await run(), 0)
  assert(!discovery.hasMore())
  const bits = new Uint8Array(1024).fill(255)
  room.actions.routing.message(bits, peer)
  assert(discovery.hasMore())
  assert.equal(await run(), 1)
  room.actions.routing.message(bits.slice(), peer)
  assert.equal(await run(), 1)
  assert.equal(asked.length, 2)
})

test('recovery and a new search each wait for the previous reply and its cooldown', async (t) => {
  const { discovery, controller, reply } = await routed(t, { a: true })
  const times = []
  reply(async () => {
    if (!times.length) await new Promise((resolve) => setTimeout(resolve, 45))
    times.push(performance.now())
    return [book]
  })
  const { signal } = controller
  await Promise.all([
    discovery.search('test', signal),
    discovery.recover(book.id, signal),
    discovery.search('test', signal),
  ])
  assert.equal(times.length, 3)
  for (const i of [1, 2]) assert(times[i] - times[i - 1] >= 300)
})

test('a refused text page offers one explicit retry instead of automatic retries', async (t) => {
  const { room, discovery, controller } = await routed(t, { a: 'unknown' })
  room.actions.catalog.message(
    { items: [], volunteer: true, indexVersion: 1, textVersion: 1 },
    peer,
  )
  let calls = 0
  room.actions.textFind.request = async () => {
    calls++
    return null
  }
  const run = (mode) => discovery.search('test', controller.signal, mode)
  assert.equal(await run('new'), 0)
  assert(discovery.hasMore())
  assert.equal(await run('resume'), 0)
  assert.equal(calls, 1)
  assert.equal(await run('more'), 0)
  assert(!discovery.hasMore())
  assert.equal(calls, 2)
})

test('digest lookups follow the file hint even when the peer supports text pages', async (t) => {
  const { room, discovery, controller, reply, asked } = await routed(t, { a: 'unknown' })
  const { catalog: list, routing, textRouting } = room.actions
  list.message({ items: [], volunteer: true, indexVersion: 1, textVersion: 1 }, peer)
  routing.message(new Uint8Array(1024), peer)
  textRouting.message(new Uint8Array(1024), peer)
  const run = () => discovery.search(book.id, controller.signal, 'resume')
  reply(() => (asked.length === 1 ? [] : [book]))
  assert.equal(await run(), 0)
  routing.message(new Uint8Array(1024).fill(255), peer)
  assert(discovery.hasMore())
  assert.equal(await run(), 1)
  textRouting.message(new Uint8Array(1024).fill(255), peer)
  assert.equal(await run(), 1)
  assert.equal(asked.length, 2)
})

test('canceled searches in line behind recovery do not renew the cooldown', async (t) => {
  const { discovery, reply, asked, controller } = await routed(t, { a: true })
  let clock = 0
  t.mock.method(performance, 'now', () => clock)
  t.mock.method(globalThis, 'setTimeout', (resolve, ms) => {
    clock += ms
    queueMicrotask(resolve)
  })
  const held = Promise.withResolvers()
  reply((_, query) => (query === book.id ? held.promise : [book]))
  const recovery = discovery.recover(book.id, controller.signal)
  const old = new AbortController()
  const canceled = discovery.search('stale', old.signal)
  old.abort()
  const result = discovery.search('test', controller.signal)
  held.resolve([])
  await Promise.all([recovery, canceled])
  assert.equal(await result, 1)
  assert.equal(asked.length, 2)
  assert.equal(clock, 301)
})

test('an early timer cannot release the next volunteer request before 300 ms', async (t) => {
  const { discovery, reply, controller } = await routed(t, { a: true })
  let clock = 0
  t.mock.method(performance, 'now', () => clock)
  t.mock.method(globalThis, 'setTimeout', (resolve, ms) => {
    clock += clock === 0 ? 299.98 : ms
    queueMicrotask(resolve)
  })
  const sent = []
  reply(() => {
    sent.push(clock)
    return [book]
  })
  await discovery.recover(book.id, controller.signal)
  await discovery.search('test', controller.signal)
  assert.equal(sent.length, 2)
  assert(sent[1] - sent[0] >= 300)
})

test('an introduction skips failed sources, rotates after a ticket and rechecks withdrawal', async (t) => {
  const { rtc, rooms } = setup()
  await rtc.connect()
  t.after(() => rtc.disconnect())
  const [room] = rooms
  const { intro, catalog } = room.actions
  for (const peerId of ['reader', 'a', 'b', 'c']) {
    room.join({ peerId })
    catalog.message({ items: peerId === 'reader' ? [] : [book], volunteer: true }, { peerId })
  }
  let time = 0
  t.mock.method(performance, 'now', () => time)
  const picks = []
  const ticket = crypto.randomUUID()
  intro.request = async (req, { target }) => {
    picks.push(target)
    if (target === 'a') throw Error('missing')
    if (target === 'b' && time > 600) room.drop({ peerId: target })
    return ticket
  }
  const run = () =>
    intro.respond(
      { id: book.id, leaf: false },
      { peerId: 'reader', signal: new AbortController().signal },
    )
  assert.equal(await run(), ticket)
  time = 301
  assert.equal(await run(), ticket)
  time = 602
  assert.equal(await run(), ticket)
  assert.deepEqual(picks, ['a', 'b', 'c', 'a', 'b', 'c'])
})
test('wrong manifest on a live ticket retries an independent introduction', async (t) => {
  const { rtc, rooms, catalog } = setup()
  await rtc.connect()
  t.after(() => rtc.disconnect())
  const [room] = rooms
  for (const peerId of ['one', 'two']) {
    room.join({ peerId })
    room.actions.catalog.message({ items: [], volunteer: true }, { peerId })
  }
  const attempts = []
  room.actions.find.request = async () => [book]
  room.actions.intro.request = async (_, { target }) => {
    attempts.push(target)
    setImmediate(() => {
      const ticket = rooms.at(-1)
      ticket.actions.manifest.request = async () =>
        target === 'one' ? { ...book, id: 'a'.repeat(64) } : book
      ticket.join({ peerId: 'leaf' })
    })
    return crypto.randomUUID()
  }
  const signal = new AbortController().signal
  assert.equal(await rtc.discovery.search('Test', signal), 1)
  const expected = await catalog.sources.get('discovery').manifest(book.id, signal)
  assert.equal(expected.id, book.id)
  assert.deepEqual(attempts, ['one', 'two'])
})

test('noisy catalogs cannot exhaust another source or the piece lane', async (t) => {
  const { rtc, rooms } = setup()
  await rtc.connect()
  t.after(() => rtc.disconnect())
  const [room] = rooms
  const { catalog, piece } = room.actions
  const check = (id) => catalog.allow({ peerId: id, byteLength: MAX_CATALOG_BYTES })
  for (let i = 0; i < 4; i++) {
    room.join({ peerId: String(i) })
    assert(check(String(i)))
    assert(check(String(i)))
    assert(!check(String(i)))
  }
  room.join({ peerId: 'other' })
  assert(!check('other'))
  assert(piece.allow({ peerId: 'other', kind: 'request', byteLength: 80 }))
})

test('rejoining search republishes both unchanged route masks after the catalog', async () => {
  const { rtc, rooms } = setup()
  await rtc.connect()
  const [room] = rooms
  const sent = []
  for (const name of ['routing', 'textRouting', 'catalog'])
    room.actions[name].send = async () => sent.push(name)
  room.join(peer)
  const mask = '1'.repeat(64)
  const state = {
    items: [book],
    volunteer: true,
    indexVersion: 1,
    textVersion: 1,
    shards: mask,
    textShards: mask,
  }
  room.actions.catalog.message(state, peer)
  assert(sent.includes('routing') && sent.includes('textRouting'))
  sent.length = 0
  rtc.setVolunteer(false)
  assert.deepEqual(sent, ['catalog'])
  sent.length = 0
  rtc.setVolunteer(true)
  assert.deepEqual(sent, ['catalog', 'routing', 'textRouting'])
  room.actions.catalog.message(state, peer)
  assert.equal(sent.length, 3)
  rtc.disconnect()
})

test('empty readers skip assignment-only updates and still send their first listing', async () => {
  const { rtc, rooms, catalog } = setup()
  await rtc.connect()
  const [room] = rooms
  const list = room.actions.catalog
  let sends = 0
  list.send = async (data) => {
    sends++
    list.sent = data
  }
  room.join(peer)
  const capable = { items: [], volunteer: true, indexVersion: 1, textVersion: 1 }
  list.message(capable, peer)
  assert.equal(sends, 1)
  catalog.addVerified(book, file, { share: true })
  rtc.announce()
  assert.equal(sends, 2)
  assert.equal(list.sent.items[0].id, book.id)
  assert(list.sent.shards && list.sent.textShards)
  catalog.setSharing(book.id, false)
  rtc.announce()
  assert.deepEqual(list.sent.items, [])
  rtc.disconnect()
})

test('UPP lookup is direct, shares the find window and follows volunteering', async () => {
  const { rtc, catalog, rooms } = setup()
  catalog.addVerified(book, file)
  catalog.setSharing(book.id, true)
  await rtc.connect()
  const [room] = rooms
  room.join(peer)
  const { catalog: list, lookup, find } = room.actions
  assert.equal(list.sent.data.upp, 1)
  assert.equal(list.sent.data.pieceSlots, 2)
  list.message(list.sent.data, peer)
  assert.equal(catalog.sources.get('peer:' + peer.peerId).pieceSlots, 2)
  const query = 'test'
  assert.equal((await lookup.respond({ query }, peer))[0].id, book.id)
  assert.deepEqual(await find.respond({ query, leaf: true }, peer), [])
  rtc.setVolunteer(false)
  assert.equal(list.sent.data.upp, undefined)
  assert.equal(list.sent.data.pieceSlots, undefined)
  room.join({ peerId: 'b' })
  assert.deepEqual(await lookup.respond({ query }, { peerId: 'b' }), [])
  rtc.disconnect()
})

test('wake events recover a stranded room once, preserve new peers and honor Off', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let online = true
  const { rtc, rooms } = setup({}, '', () => online)
  await rtc.connect()
  rtc.recover()
  t.mock.timers.tick(17000)
  rtc.recover()
  t.mock.timers.tick(1000)
  assert.equal(rtc.connected, false)
  rtc.recover()
  t.mock.timers.tick(1000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(rooms.length, 2)
  rtc.recover()
  rooms[1].join(peer)
  t.mock.timers.tick(20000)
  assert.equal(rtc.pollStatus().direct, 1)
  rooms[1].drop(peer)
  rtc.recover()
  online = false
  rtc.disconnect()
  rtc.recover()
  t.mock.timers.tick(60000)
  assert.equal(rooms.length, 2)
  assert.equal(rtc.connected, false)
})

test('a volunteer advertises a smaller window on a paced link without changing file rights', async () => {
  let slow = true
  const { rtc, catalog, rooms } = setup(
    {},
    '',
    () => true,
    () => slow,
  )
  catalog.addVerified(book, file, { share: true })
  await rtc.connect()
  rooms[0].join(peer)
  const list = rooms[0].actions.catalog
  assert.equal(list.sent.data.pieceSlots, 1)
  slow = false
  rtc.announce()
  assert.equal(list.sent.data.pieceSlots, 2)
  catalog.setSharing(book.id, false)
  rtc.announce()
  assert.equal(list.sent.data.pieceSlots, undefined)
  assert.equal(list.sent.data.items.length, 0)
  rtc.disconnect()
})

test('legacy routing omits empty startup masks but always clears a previously visible route', async (t) => {
  const { rtc, rooms } = setup()
  await rtc.connect()
  t.after(() => rtc.disconnect())
  const [room] = rooms
  const wire = []
  for (const kind of ['routing', 'textRouting'])
    room.actions[kind].send = async (data) => wire.push(data)
  room.join(peer)
  const full = '1'.repeat(64)
  const state = {
    items: [],
    volunteer: true,
    indexVersion: 1,
    textVersion: 1,
    shards: full,
    textShards: full,
  }
  room.actions.catalog.message(state, peer)
  assert.equal(wire.length, 0)
  room.actions.catalog.message({ ...state, items: [book] }, peer)
  assert.equal(wire.length, 2)
  room.actions.catalog.message(state, peer)
  assert.equal(wire.length, 4)
  assert(wire.slice(2).every((mask) => mask.length === 1024 && !mask.some(Boolean)))
})

test('membership changes notify only reassigned holders and explicit withdrawals still reach all peers', async (t) => {
  const { rtc, rooms, catalog } = setup()
  catalog.addVerified(book, file, { share: true })
  await rtc.connect()
  const [room] = rooms
  const list = room.actions.catalog
  const byTarget = new Map()
  let messages = 0,
    bytes = 0
  list.send = async (data, { target }) => {
    byTarget.set(target, data)
    messages++
    bytes += Buffer.byteLength(JSON.stringify(data))
  }
  const state = { items: [], volunteer: true, indexVersion: 1, textVersion: 1 }
  const holders = Array.from({ length: 32 }, (_, i) => ({ peerId: 'holder' + i }))
  for (const p of holders) {
    room.join(p)
    list.message(state, p)
  }
  t.diagnostic(JSON.stringify({ messages, bytes }))
  assert(messages < 32 + (32 * 33) / 2)
  for (const kind of ['shards', 'textShards']) {
    for (let i = 0; i < 64; i++)
      assert.equal([...byTarget.values()].filter((d) => d[kind]?.[i] === '1').length, 2)
  }
  const before = messages
  catalog.setSharing(book.id, false)
  rtc.announce()
  assert.equal(messages, before + holders.length)
  assert([...byTarget.values()].every((d) => !d.items.length))
  rtc.disconnect()
})
