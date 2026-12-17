import { CHUNK, REQUEST_TIMEOUT_MS, goodHash, readSummaries, summary } from './swarm.js'

const FANOUT = 3
const LIMIT = 20
const isMatch = (book, q) => book.id === q || book.name.toLowerCase().includes(q)
const targets = (direct, exclude) =>
  [...direct].filter(([key, s]) => s.volunteer && key !== exclude).slice(0, FANOUT)
const request = (session, name, input, output) => {
  const action = session.makeAction(name, { kind: 'request' })
  action.onReceive(({ kind, byteLength }) => byteLength <= (kind === 'request' ? input : output))
  return action
}

// An introduction creates a separate, short-lived WebRTC connection. The
// intermediary sees the digest and room ticket but never handles file bytes.
function transferRoom(joinRoom, ticket, onClose) {
  const session = joinRoom(
    {
      appId: 'openread-p2p-v3',
      identity: 'none',
      password: ticket,
      maxUsers: 2,
      maxReceiveBytes: CHUNK * 2,
    },
    'book-' + ticket,
  )
  let timer,
    closed = false
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    session.leave().catch(() => {})
    onClose()
  }
  function touch() {
    clearTimeout(timer)
    timer = setTimeout(close, 60000)
  }
  touch()
  session.ready.catch(close)
  session.onPeerLeave(close)
  const piece = request(session, 'piece', 256, CHUNK)
  const manifest = request(session, 'manifest', 256, 96 * 1024)
  return { session, piece, manifest, close, touch }
}

export function createDiscovery({
  session,
  joinRoom,
  direct,
  snapshot,
  readPiece,
  onSource,
  volunteering,
}) {
  const find = request(session, 'find', 1536, 32 * 1024)
  const intro = request(session, 'intro', 256, 128)
  const incoming = new Set()
  const recent = new Map()
  let closed = false,
    channel,
    connecting,
    activeRoute
  let matches = new Map()
  const enabled = () => !closed && volunteering()
  const own = () => {
    const { books, extra } = snapshot()
    return [...books, ...extra]
  }
  const clearIncoming = () => {
    for (const room of incoming) room.close()
  }
  const budget = (peer, action) => {
    if (!enabled() || !direct.has(peer)) return false
    const key = action + peer
    const now = performance.now()
    if ((recent.get(key) ?? -Infinity) > now - 300) return false
    if (recent.size >= 64) recent.delete(recent.keys().next().value)
    recent.set(key, now)
    return true
  }
  async function ask(query, leaf, exclude, signal) {
    const routes = new Map()
    const results = await Promise.allSettled(
      targets(direct, exclude).map(async ([target]) => {
        const raw = await find.request(
          { query, leaf },
          { target, signal, timeoutMs: leaf ? 1800 : 4000 },
        )
        if (!Array.isArray(raw) || raw.length > LIMIT) throw Error('Invalid search result')
        return { target, books: readSummaries(raw) }
      }),
    )
    for (const r of results) {
      if (r.status !== 'fulfilled' || !r.value.books || !direct.get(r.value.target)?.volunteer)
        continue
      for (const [id, b] of r.value.books) {
        if (!isMatch(b, query) || routes.has(id)) continue
        if (leaf && !direct.get(r.value.target).books.has(id)) continue
        routes.set(id, { target: r.value.target, book: b })
        if (routes.size === LIMIT) return routes
      }
    }
    return routes
  }
  find.onRequest(async ({ query, leaf } = {}, { peerId, signal }) => {
    if (
      typeof query !== 'string' ||
      query.length > 384 ||
      Array.from(query).length < 3 ||
      Array.from(query).length > 192 ||
      typeof leaf !== 'boolean' ||
      !budget(peerId, 'find')
    )
      return []
    if (leaf)
      return own()
        .filter((b) => isMatch(b, query))
        .slice(0, LIMIT)
        .map(summary)
    const routes = await ask(query, true, peerId, signal)
    return enabled() ? [...routes.values()].map(({ book }) => book) : []
  })
  intro.onRequest(async ({ id, leaf } = {}, { peerId, signal }) => {
    if (!goodHash(id) || typeof leaf !== 'boolean' || !budget(peerId, 'intro'))
      throw Error('Introduction unavailable')
    if (!leaf) {
      const provider = [...direct].find(
        ([key, p]) => key !== peerId && p.volunteer && p.books.has(id),
      )
      if (!provider) throw Error('Source gone')
      return intro.request({ id, leaf: true }, { target: provider[0], signal, timeoutMs: 5000 })
    }
    if (incoming.size >= 2 || !own().some((b) => b.id === id)) throw Error('Unavailable')
    const ticket = crypto.randomUUID()
    const room = transferRoom(joinRoom, ticket, () => incoming.delete(room))
    incoming.add(room)
    room.manifest.onRequest((key) => {
      const book = own().find((b) => b.id === id)
      if (!enabled() || key !== id || !book) throw Error('Withdrawn')
      return book
    })
    room.piece.onRequest(async (req) => {
      if (!enabled() || req?.id !== id) throw Error('Unavailable')
      room.touch()
      const bytes = await readPiece(req)
      if (!enabled()) throw Error('Withdrawn')
      return bytes
    })
    return ticket
  })

  async function connect(id, target, signal) {
    if (!direct.get(target)?.volunteer) {
      target = (await ask(id, false, null, signal)).get(id)?.target
      if (!target) throw Error('No provider')
    }
    const ticket = await intro.request({ id, leaf: false }, { target, signal, timeoutMs: 7000 })
    if (
      closed ||
      !direct.get(target)?.volunteer ||
      typeof ticket !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(ticket)
    )
      throw Error('Invalid introduction')
    signal.throwIfAborted()
    channel?.close()
    const room = transferRoom(joinRoom, ticket, () => {
      if (channel === room) channel = undefined
    })
    channel = room
    room.id = id
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(20000)])
    try {
      room.target = await new Promise((resolve, reject) => {
        room.session.onPeerJoin(({ peerId }) => resolve(peerId))
        timeout.addEventListener('abort', () => reject(timeout.reason), { once: true })
        room.session.ready.catch(reject)
      })
      if (channel !== room) throw Error('Expired room')
      return room
    } catch (e) {
      room.close()
      throw e
    }
  }
  // The scheduler can ask for four pieces together. They share one introduction,
  // including after an idle room closes or the tab wakes up.
  async function getRoom(id, signal) {
    if (channel?.id === id && channel.target) return channel
    if (!connecting) {
      activeRoute = matches.get(id) ?? activeRoute
      connecting = connect(id, activeRoute?.target, signal).finally(() => {
        connecting = undefined
      })
    }
    return connecting
  }
  function publish() {
    const books = new Map()
    for (const [id, { book }] of matches) books.set(id, book)
    if (activeRoute) books.set(activeRoute.book.id, activeRoute.book)
    const source = {
      books,
      ephemeral: true,
      async manifest(id, abort) {
        const room = await getRoom(id, abort)
        return room.manifest.request(id, {
          target: room.target,
          signal: abort,
          timeoutMs: REQUEST_TIMEOUT_MS,
        })
      },
      async request(id, index, abort) {
        const room = await getRoom(id, abort)
        room.touch()
        return room.piece.request(
          { id, index },
          { target: room.target, signal: abort, timeoutMs: REQUEST_TIMEOUT_MS },
        )
      },
    }
    onSource('discovery', books.size ? source : null)
  }
  async function search(query, signal) {
    const results = query ? await ask(query, false, null, signal) : new Map()
    if (closed || signal.aborted) return
    for (const id of results.keys())
      if ([...direct.values()].some((s) => s.books.has(id))) results.delete(id)
    matches = results
    publish()
    return matches.size
  }
  return {
    search,
    clearIncoming,
    async recover(id, signal) {
      const result = await ask(id, false, null, signal)
      if (closed || signal.aborted || snapshot().wanted !== id || !result.has(id)) return
      activeRoute = result.get(id)
      publish()
    },
    finish() {
      channel?.close()
      if (!activeRoute) return
      activeRoute = undefined
      publish()
    },
    close() {
      closed = true
      clearIncoming()
      channel?.close()
      onSource('discovery', null)
    },
  }
}
