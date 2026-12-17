import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPeerNetwork } from '../peer-network.js'
import { Catalog } from '../catalog.js'
import { bookMeta, makeTransfer, receive, MAX_CATALOG_BYTES, REQUEST_TIMEOUT_MS } from '../swarm.js'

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
function setup(sockets = {}) {
  const catalog = new Catalog()
  const rooms = []
  const rtc = createPeerNetwork({
    joinRoom() {
      const room = fakeRoom()
      rooms.push(room)
      return room
    },
    getRelaySockets: () => sockets,
    online: () => true,
    onSource: (id, source) => catalog.updateSource(id, source),
    onChange: () => {},
    onSendError: assert.fail,
    snapshot: () => catalog.announcement(),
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
    data: { books: [], items: [], wanted: '', largeFiles: true, volunteer: true, indexVersion: 1 },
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
