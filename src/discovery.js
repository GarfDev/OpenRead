import { chooseTerm, textScore } from './text-index.js'
import { matchesBook, foldSearch } from './library.js'
import { covers } from './peer-index.js'
import { CHUNK, REQUEST_TIMEOUT_MS, goodHash, readSummaries, summary } from './swarm.js'

const SEARCH_BATCH = 3
const LIMIT = 20
const REQUEST_GAP = 300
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
  lookup,
  textPage,
}) {
  const find = request(session, 'find', 1536, 32 * 1024)
  const textFind = request(session, 'textFind', 1536, 32 * 1024)
  const intro = request(session, 'intro', 256, 128)
  const incoming = new Set()
  const recent = new WeakMap()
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
    const source = direct.get(peer)
    const times = recent.get(source.request) ?? {}
    const now = performance.now()
    if ((times[action] ?? -Infinity) > now - REQUEST_GAP) return false
    times[action] = now
    recent.set(source.request, times)
    return true
  }
  // The initial hint describes the same route, even when it arrives after a hit.
  const revision = (peer, cursor) =>
    cursor?.term && peer.textVersion
      ? (peer.textRouteKey ?? peer.textCoverage ?? peer)
      : (peer.routeKey ?? peer.coverage ?? peer.request ?? peer)
  const nextProbe = new WeakMap()
  // Recovery and interactive searches spend the same allowance at the receiver.
  function queueProbe(peer) {
    const connection = peer.request ?? peer
    const previous = nextProbe.get(connection)
    let release
    nextProbe.set(
      connection,
      new Promise((resolve) => {
        release = resolve
      }),
    )
    return { previous, release }
  }
  function eligible(cursor, peer, manual) {
    const state = cursor.seen.get(revision(peer, cursor))
    if (!state) return true
    if (state === 'refused') return manual
    if (state !== 'unhinted') return false
    return cursor.term && peer.textVersion
      ? !!textScore(peer.textCoverage, cursor.term)
      : covers(peer.coverage, cursor.query)
  }
  let pass
  async function ask(query, signal, cursor, manual = false) {
    const routes = new Map()
    const term = cursor?.term
    const preferred = []
    const positive = [],
      unknown = [],
      stale = []
    for (const [id, peer] of direct) {
      if (!peer.volunteer) continue
      const key = revision(peer, cursor)
      if (cursor && !eligible(cursor, peer, manual)) {
        const last = cursor.replies.get(id)
        if (!manual || last?.key !== key || !last.after) continue
      }
      if (term && peer.textVersion) {
        const weight = textScore(peer.textCoverage, term)
        if (weight) preferred.push({ id, weight })
        else if (!peer.textCoverage) unknown.push(id)
        else stale.push(id)
      } else if (!peer.indexed || !peer.coverage) unknown.push(id)
      else if (covers(peer.coverage, query)) positive.push(id)
      else stale.push(id)
    }
    const digest = goodHash(query)
    async function probe(targets) {
      const until = performance.now() + 4000
      const results = await Promise.allSettled(
        targets.map(async (target) => {
          const peer = direct.get(target)
          if (closed || signal.aborted || !peer?.volunteer) return
          const key = revision(peer, cursor)
          const slot = queueProbe(peer)
          let sent = false
          try {
            if (slot.previous) {
              const deadline = await slot.previous
              // A timer can wake early, including at a fractional millisecond.
              for (;;) {
                const wait = deadline - performance.now()
                if (wait <= 0) break
                await new Promise((resolve) => setTimeout(resolve, Math.floor(wait) + 1))
              }
            }
            const current = direct.get(target)
            if (
              closed ||
              signal.aborted ||
              !current?.volunteer ||
              revision(current, cursor) !== key
            )
              return
            const timeoutMs = Math.floor(until - performance.now())
            if (timeoutMs < 1) return
            const hint = term && current.textVersion ? current.textCoverage : current.coverage
            const retry = cursor?.seen.get(key) === 'refused'
            cursor?.seen.set(key, hint || retry ? 'done' : 'unhinted')
            const options = { target, signal, timeoutMs }
            sent = true
            if (term && peer.textVersion) {
              const previous = cursor.replies.get(target)
              const after = previous?.key === key ? previous.after : ''
              const page = await textFind.request({ term, after }, options)
              if (page === null && !retry) cursor.seen.set(key, 'refused')
              if (
                performance.now() > until ||
                !Array.isArray(page?.items) ||
                page.items.length > LIMIT ||
                !validCursor(page.after)
              )
                return
              const books = readSummaries(page.items)
              if (!books || (page.after && page.after <= after)) return
              if (
                page.after &&
                page.after !== '~' &&
                page.after.replace(/^~/, '') !== page.items.at(-1)?.id
              )
                return
              return { key, books, after: page.after }
            }
            const raw = await find.request({ query, leaf: false }, options)
            if (performance.now() > until || !Array.isArray(raw) || raw.length > LIMIT) return
            const books = readSummaries(raw)
            if (books) return { key, books }
          } finally {
            // Only a request that reached the transport spends a search slot.
            slot.release(sent ? performance.now() + REQUEST_GAP : -Infinity)
          }
        }),
      )
      if (closed || signal.aborted) return
      const peers = [...direct.values()]
      for (const [i, result] of results.entries()) {
        const target = targets[i]
        const peer = direct.get(target)
        if (
          result.status !== 'fulfilled' ||
          !result.value ||
          !peer?.volunteer ||
          revision(peer, cursor) !== result.value.key
        )
          continue
        const { key, books } = result.value
        for (const [id, book] of books) {
          if (
            (digest ? id !== query : !matchesBook(book, query)) ||
            ((!digest || cursor) && peers.some((peer) => peer.books.has(id)))
          ) {
            books.delete(id)
            continue
          }
          if (!routes.has(id)) routes.set(id, { target, book })
        }
        // LIMIT bounds each response. Keep other respondents as independent routes.
        if (cursor && (books.size || result.value.after !== undefined)) {
          const previous = cursor.replies.get(target)
          if (previous?.key === key)
            for (const [id, book] of previous.books) if (!books.has(id)) books.set(id, book)
          if (books.size || result.value.after) cursor.seen.set(key, 'done')
          cursor.replies.set(target, { key, books, after: result.value.after })
        }
      }
    }
    // A stale bitmap changes priority, never eligibility. Stop disclosing the
    // query once a wave yields a usable result.
    preferred.sort((a, b) => b.weight - a.weight)
    for (const group of [preferred.map((p) => p.id), positive, unknown, stale]) {
      for (let i = 0; i < group.length; i += SEARCH_BATCH) {
        if (closed || signal.aborted || (cursor && cursor !== pass) || routes.size) return routes
        await probe(group.slice(i, i + SEARCH_BATCH))
      }
    }
    return routes
  }
  const validCursor = (value) =>
    typeof value === 'string' && /^(?:~?)(?:[a-f0-9]{64})?$/.test(value)
  textFind.onRequest(async (data, { peerId }) => {
    const { term, after } = data ?? {}
    if (
      !textPage ||
      typeof term !== 'string' ||
      term.length > 384 ||
      Array.from(term).length < 3 ||
      Array.from(term).length > 192 ||
      /[\s\p{Cc}]/u.test(term) ||
      term !== foldSearch(term) ||
      !validCursor(after) ||
      !budget(peerId, 'find')
    )
      return null
    const page = textPage(term, peerId, after)
    return { items: page.items.map(summary), after: page.after }
  })
  find.onRequest(async ({ query, leaf } = {}, { peerId }) => {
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
        .filter((b) => matchesBook(b, query))
        .slice(0, LIMIT)
        .map(summary)
    return lookup(query, peerId, LIMIT)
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
    room.piece.onRequest(async (req, { signal } = {}) => {
      if (!enabled() || req?.id !== id) throw Error('Unavailable')
      room.touch()
      const bytes = await readPiece(req, signal, () => enabled() && incoming.has(room))
      if (!enabled()) throw Error('Withdrawn')
      return bytes
    })
    return ticket
  })

  async function connect(id, target, signal) {
    if (!direct.get(target)?.volunteer) {
      target = (await ask(id, signal)).get(id)?.target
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
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(40000)])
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
  function collect(cursor) {
    const live = new Map()
    for (const [target, { key, books }] of cursor.replies) {
      const peer = direct.get(target)
      if (!peer?.volunteer || revision(peer, cursor) !== key) {
        cursor.replies.delete(target)
        continue
      }
      for (const [id, book] of books) if (!live.has(id)) live.set(id, { target, book })
    }
    if (
      matches.size !== live.size ||
      [...matches].some(
        ([id, route]) => live.get(id)?.target !== route.target || live.get(id)?.book !== route.book,
      )
    ) {
      matches = live
      publish()
    }
    return matches.size
  }
  async function search(query, signal, mode = 'new', manual = mode === 'more') {
    if (closed || signal.aborted) return
    if (mode === 'new' || pass?.signal !== signal || pass.query !== query) {
      const masks = [...direct.values()]
        .filter((p) => p.volunteer && p.textVersion)
        .map((p) => p.textCoverage)
      pass = {
        query,
        signal,
        term: chooseTerm(query, masks),
        seen: new WeakMap(),
        replies: new Map(),
      }
    }
    const current = pass
    const count = collect(current)
    if (!query || (mode !== 'more' && count)) return count
    // A provider lookup may already have connected the exact source.
    if (mode !== 'more' && goodHash(query))
      for (const peer of direct.values()) if (peer.books.has(query)) return count
    await ask(query, signal, current, manual)
    if (closed || signal.aborted || current !== pass) return
    return collect(current)
  }
  return {
    search,
    withdraw(target) {
      if (pass?.replies.delete(target)) collect(pass)
    },
    hasMore() {
      if (closed || !pass?.query || pass.signal.aborted) return false
      for (const [id, peer] of direct)
        if (peer.volunteer && (eligible(pass, peer, true) || pass.replies.get(id)?.after))
          return true
      return false
    },
    clearIncoming,
    async recover(id, signal) {
      const result = await ask(id, signal)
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
