import { createListingStops } from '../apps/web/listing-stops.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createIndexPages } from '../apps/web/index-pages.js'
import { createProviders } from '../apps/web/providers.js'
import { createProviderSigner, readProvider } from '../apps/web/provider-records.js'

const digest = 'a'.repeat(64)
const self = 'A'.repeat(20)
const origin = 'B'.repeat(20)
const reader = 'C'.repeat(20)
function setup(t, settings) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1700000000000 })
  const actions = {}
  const sent = []
  const session = {
    makeAction(name) {
      return (actions[name] = {
        onReceive(fn) {
          this.allow = fn
        },
        onRequest(fn) {
          this.respond = fn
        },
        onMessage(fn) {
          this.receive = fn
        },
        async send(event, opts) {
          sent.push({ event, ...opts })
        },
      })
    },
  }
  const community = {
    self: () => self,
    prefer: assert.fail,
    watchStops(fn) {
      this.notify = fn
    },
  }
  const signer = createProviderSigner(origin)
  const direct = new Map()
  const add = (id, key, ids = []) =>
    direct.set(id, {
      compact: true,
      providerKey: key,
      books: new Map(ids.map((id) => [id, { id }])),
    })
  add(origin, signer.key, [digest])
  add(reader, 'c'.repeat(64))
  const books = []
  let enabled = true
  const directory = createProviders({
    session,
    settings,
    community,
    direct,
    snapshot: () => ({ books, extra: [] }),
    volunteering: () => enabled,
  })
  const off = () => {
    enabled = false
    directory.withdraw()
  }
  t.after(() => {
    signer.close()
    directory.close()
  })
  return {
    directory,
    add,
    signer,
    direct,
    community,
    sent,
    books,
    off,
    actions,
    put: actions.providerPut,
    find: actions.providerGet,
  }
}

test('only opted-in seeds publish to capable neighbors, refresh and withdraw', (t) => {
  const { directory, add, sent, books, off } = setup(t)
  add('Z'.repeat(20), undefined)
  const { providerKey } = directory.capability()
  directory.changed()
  t.mock.timers.tick(100)
  assert.equal(sent.length, 0)
  books.push({ id: digest, name: 'Never put titles in a provider record.txt' })
  directory.changed()
  t.mock.timers.tick(100)
  assert.deepEqual(new Set(sent.map((x) => x.target)), new Set([origin, reader]))
  assert(!JSON.stringify(sent).includes('titles'))
  assert.equal(readProvider(sent[0].event).key, providerKey)
  t.mock.timers.tick(30000)
  assert.equal(sent.length, 4)
  assert.equal(readProvider(sent[2].event).seq, 2)
  books.pop()
  directory.changed()
  t.mock.timers.tick(100)
  assert.equal(readProvider(sent.at(-1).event).available, false)
  books.push({ id: digest })
  directory.changed()
  t.mock.timers.tick(100)
  off()
  assert.deepEqual(directory.capability(), {})
  assert.equal(readProvider(sent.at(-1).event).available, false)
  const count = sent.length
  t.mock.timers.tick(90000)
  assert.equal(sent.length, count)
})

test('replies require direct agreement and current sequence, TTL, membership and consent', async (t) => {
  const { put, find, signer, directory, direct, off } = setup(t)
  const reply = async () => (await find.respond(digest, { peerId: reader }))?.events
  const issue = (event) => put.receive(event, { peerId: origin })
  assert(!put.allow({ byteLength: 513 }))
  assert(!find.allow({ kind: 'request', byteLength: 97 }))
  assert(!find.allow({ kind: 'response', byteLength: 2049 }))
  const initial = signer.sign(digest, true)
  put.receive(initial, { peerId: reader })
  issue({ ...initial, sig: '0'.repeat(128) })
  issue(signer.sign('f'.repeat(64), true))
  assert.deepEqual(await reply(), [])
  const live = signer.sign(digest, true)
  issue(live)
  assert.deepEqual(await reply(), [live])
  issue(signer.sign(digest, false))
  issue(live)
  assert.deepEqual(await reply(), [])
  issue(signer.sign(digest, true))
  t.mock.timers.tick(60000)
  assert.deepEqual(await reply(), [])
  issue(signer.sign(digest, true))
  direct.get(origin).books.clear()
  directory.update(origin, signer.key)
  assert.deepEqual(await reply(), [])
  direct.delete(origin)
  directory.update(origin)
  issue(live)
  assert.deepEqual(await reply(), [])
  off()
  assert.equal(await reply(), undefined)
})

test('a verified referral still requires the matching live key and digest', async (t) => {
  const { directory, signer, direct, community, find, add } = setup(t)
  direct.delete(origin)
  const id = signer.key
  let dials = 0
  const lookup = () => directory.lookup(digest, new AbortController().signal)
  find.request = async () => ({ events: [signer.sign('b'.repeat(64), true)] })
  assert.equal(await lookup(), false)
  const event = signer.sign(digest, true)
  find.request = async (q, { target }) => {
    assert.equal(q, digest)
    assert.equal(target, reader)
    return { events: [event] }
  }
  community.prefer = (peerId) => {
    assert.equal(peerId, origin)
    dials++
    queueMicrotask(() => {
      add(origin, dials === 1 ? 'f'.repeat(64) : id, dials === 2 ? [] : [digest])
      directory.update(origin)
    })
    return true
  }
  for (const expected of [false, false, true]) {
    direct.delete(origin)
    assert.equal(await lookup(), expected)
  }
  assert.equal(dials, 3)
})

test('shutting down cancels pending dials and prevents further requests', async (t) => {
  const { directory, community, direct, find, signer } = setup(t)
  direct.delete(origin)
  const started = Promise.withResolvers()
  community.prefer = (_, signal) => {
    started.resolve(signal)
    return true
  }
  find.request = async () => ({ events: [signer.sign(digest, true)] })
  const run = directory.lookup(digest, new AbortController().signal)
  const signal = await started.promise
  directory.close()
  assert.equal(await run, false)
  assert(signal.aborted)
  assert.equal(await directory.lookup(digest, new AbortController().signal), false)
})

test('bound work before signature checks and stop returning records on key rotation', async (t) => {
  t.mock.method(performance, 'now', () => Date.now())
  const { put, find, signer, directory, direct } = setup(t)
  const event = signer.sign(digest, true)
  const read = () => find.respond(digest, { peerId: reader })
  for (let i = 0; i < 64; i++) put.receive({ ...event, sig: '' }, { peerId: origin })
  put.receive(event, { peerId: origin })
  assert.deepEqual((await read()).events, [])
  for (let i = 1; i < 8; i++) assert(await read())
  assert.equal(await read(), null)
  for (const id of ['D', 'E', 'F']) {
    const peerId = id.repeat(20)
    direct.set(peerId, { books: new Map() })
    for (let n = 0; n < 8; n++) assert(await find.respond(digest, { peerId }))
  }
  assert.equal(await find.respond(digest, { peerId: origin }), null)
  t.mock.timers.tick(1000)
  const old = direct.get(origin).providerKey
  direct.get(origin).providerKey = 'f'.repeat(64)
  directory.update(origin, old)
  put.receive(event, { peerId: origin })
  assert.deepEqual((await read()).events, [])
})

test('viewing a referral before expiry does not extend its validity through slow dialing', async (t) => {
  const { directory, signer, direct, community, find, add } = setup(t)
  direct.delete(origin)
  const event = signer.sign(digest, true)
  t.mock.timers.tick(59000)
  find.request = async () => ({ events: [event] })
  const started = Promise.withResolvers()
  community.prefer = () => {
    started.resolve()
    return true
  }
  const run = directory.lookup(digest, new AbortController().signal)
  await started.promise
  t.mock.timers.tick(1000)
  add(origin, signer.key, [digest])
  directory.update(origin)
  assert.equal(await run, false)
})

test('a second volunteer supplies a signed route while the first path is unresponsive', async (t) => {
  const { directory, signer, direct, community, find, add } = setup(t)
  direct.delete(origin)
  const slow = 'S'.repeat(20)
  const via = 'V'.repeat(20)
  add(slow, 'a'.repeat(64))
  const requests = []
  let stalled
  find.request = async (id, { target, signal }) => {
    assert.equal(id, digest)
    requests.push(target)
    if (target === slow) {
      stalled = signal
      return new Promise(() => {})
    }
    if (target === reader) return { events: [], contacts: [{ peerId: via, key: 'b'.repeat(64) }] }
    assert.equal(target, via)
    return { events: [signer.sign(digest, true)] }
  }
  community.prefer = (id) => {
    if (id === via) add(via, 'b'.repeat(64))
    else if (id === origin) add(origin, signer.key, [digest])
    else return false
    directory.update(id)
    return true
  }
  assert(await directory.lookup(digest, new AbortController().signal))
  assert.deepEqual(requests, [slow, reader, via])
  assert(stalled.aborted)
})

test('merge signed withdrawals before selecting routes in either order', async (t) => {
  const { directory, signer, direct, community, find } = setup(t)
  direct.delete(origin)
  let dials = 0
  community.prefer = () => {
    dials++
    return false
  }
  const offer = signer.sign(digest, true)
  const withdrawal = signer.sign(digest, false)
  for (const events of [
    [offer, withdrawal],
    [withdrawal, offer],
  ]) {
    find.request = async () => ({ events })
    assert.equal(await directory.lookup(digest, new AbortController().signal), false)
  }
  assert.equal(dials, 0)
})

test('a signer cannot lend a later expiry to a different peer', async (t) => {
  const { directory, direct, community, find } = setup(t)
  direct.delete(origin)
  const { generateSecretKey, finalizeEvent } = await import('nostr-tools/pure')
  const key = generateSecretKey()
  const event = (peer, seq) =>
    finalizeEvent(
      {
        kind: 20747,
        tags: [],
        created_at: Math.floor(Date.now() / 1000),
        content: JSON.stringify(['openread-provider-v1', peer, digest, true, seq]),
      },
      key,
    )
  const offer = event(origin, 1)
  t.mock.timers.tick(59000)
  const conflict = event('Z'.repeat(20), 2)
  key.fill(0)
  let dials = 0
  community.prefer = () => {
    dials++
    return false
  }
  find.request = async () => ({ events: [offer, conflict] })
  assert.equal(await directory.lookup(digest, new AbortController().signal), false)
  assert.equal(dials, 0)
})

test('withdrawal on another path invalidates a pending confirmation', async (t) => {
  const { directory, signer, direct, community, find, add } = setup(t)
  direct.delete(origin)
  add('V'.repeat(20), 'd'.repeat(64))
  const offer = signer.sign(digest, true)
  const withdrawal = signer.sign(digest, false)
  const pending = Promise.withResolvers()
  community.prefer = () => {
    pending.resolve()
    return true
  }
  find.request = async (_, { target }) => {
    if (target === reader) return { events: [offer] }
    await pending.promise
    setImmediate(() => {
      add(origin, signer.key, [digest])
      directory.update(origin)
    })
    return { events: [withdrawal] }
  }
  assert.equal(await directory.lookup(digest, new AbortController().signal), false)
})

test('a withdrawal on a separate lookup invalidates a dial and future attempts, even for a reader', async (t) => {
  const { directory, direct, add, community, find, signer, off } = setup(t)
  off()
  direct.delete(origin)
  const start = Promise.withResolvers()
  const listing = signer.sign(digest, true),
    stop = signer.sign(digest, false)
  let dials = 0
  community.prefer = () => {
    start.resolve()
    dials++
    return true
  }
  const lookup = () => directory.lookup(digest, new AbortController().signal)
  find.request = async () => ({ events: [listing] })
  const pending = lookup()
  await start.promise
  find.request = async () => ({ events: [stop] })
  assert(!(await lookup()))
  add(origin, signer.key, [digest])
  directory.update(origin)
  assert(!(await pending))
  direct.delete(origin)
  find.request = async () => ({ events: [listing] })
  assert(!(await lookup()))
  assert.equal(dials, 1)
})
test('an opt-in source withdraws all live leases across disconnect and relay handoff', (t) => {
  const { directory, community, sent, books, direct } = setup(t, () => ({ publish: true }))
  const notices = []
  let reachable = false
  community.publishStop = (e) => {
    if (reachable) notices.push(e)
    return reachable
  }
  directory.capability()
  books.push({ id: digest, name: 'private-marker.txt', size: 12 })
  directory.changed()
  t.mock.timers.tick(100)
  t.mock.timers.tick(30000)
  const first = sent[0].event,
    second = sent.at(-1).event
  assert.notEqual(first.id, second.id)
  direct.clear()
  books.pop()
  directory.changed()
  t.mock.timers.tick(100)
  assert.equal(notices.length, 0)
  reachable = true
  t.mock.timers.tick(1100)
  assert.equal(notices.length, 2)
  for (const e of notices) {
    assert(!JSON.stringify(e).includes(digest))
    assert(!JSON.stringify(e).includes('private-marker'))
  }
  const next = setupReader(notices)
  for (const e of [first, second]) assert(!next.permits(e, readProvider(e)))
  directory.close()
  t.mock.timers.tick(50000)
  assert.equal(notices.length, 2)
})
function setupReader(notices) {
  const stops = createListingStops()
  for (const n of notices) assert(stops.notice(n))
  return stops
}
test('a newcomer rejects an opaque stop received before the referral, but another signer can help', async (t) => {
  const { directory, signer, direct, find, community, add } = setup(t)
  const old = signer.sign(digest, true)
  community.notify(signer.stop(old))
  direct.delete(origin)
  const fresh = createProviderSigner('D'.repeat(20))
  find.request = async () => ({ events: [old, fresh.sign(digest, true)] })
  const dials = []
  community.prefer = (id) => {
    dials.push(id)
    add(id, fresh.key, [digest])
    directory.update(id)
    return true
  }
  assert(await directory.lookup(digest, new AbortController().signal))
  assert.deepEqual(dials, ['D'.repeat(20)])
  fresh.close()
})

test('a stop and reapproval in one frame cannot reuse the withdrawn proof', (t) => {
  const { directory, community, sent, books } = setup(t, () => ({ publish: true }))
  const notices = []
  community.publishStop = (e) => notices.push(e)
  directory.capability()
  const item = { id: digest, name: 'new.txt', size: 2 }
  books.push(item)
  directory.changed(true)
  t.mock.timers.tick(100)
  const old = sent[0].event
  books.pop()
  directory.changed(true)
  books.push(item)
  directory.changed(true)
  t.mock.timers.tick(100)
  const fresh = sent.at(-1).event
  const stops = setupReader(notices)
  assert(!stops.permits(old, readProvider(old)))
  assert(stops.permits(fresh, readProvider(fresh)))
})

test('one selective hint can cover multiple editions on the same live channel', async (t) => {
  const { actions, direct, signer, directory, community } = setup(t, () => ({}))
  const ids = [digest, 'b'.repeat(64)]
  const books = ids.map((id, i) => ({
    id,
    size: 123,
    name: 'Garden ' + (2021 + i) + '.txt',
    parts: [id],
  }))
  const proofs = new Map(ids.map((id) => [id, signer.sign(id, true)]))
  const serverActions = {}
  const server = createIndexPages({
    session: {
      makeAction(name) {
        return (serverActions[name] = {
          onReceive() {},
          onRequest(fn) {
            this.respond = fn
          },
        })
      },
    },
    direct: new Map([[self, { indexPages: 1 }]]),
    settings: () => ({ publish: true, serve: true }),
    self: () => origin,
    proof: (id) => proofs.get(id),
    signPage: signer.signPage,
    permits: createListingStops().permits,
    snapshot: () => ({ books, extra: [] }),
  })
  t.after(() => server.close())
  direct.set(origin, {
    ...direct.get(origin),
    indexPages: 1,
    pageSource: true,
    pageServe: true,
    books: new Map(books.map((b) => [b.id, b])),
  })
  community.prefer = assert.fail
  let requests = 0
  actions.indexFind.request = async (request) => {
    requests++
    assert.equal(request[0], 'garden')
    return JSON.parse(
      JSON.stringify(await serverActions.indexFind.respond(request, { peerId: self })),
    )
  }
  const signal = new AbortController().signal
  assert.equal(await directory.lookupPages('garden 2022', signal), true)
  assert.equal(requests, 1)
  assert.equal(await directory.lookupPages('garden 2023', signal), false)
})
