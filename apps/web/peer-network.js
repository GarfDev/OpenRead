import { buildTextIndex } from './text-index.js'
import {
  ROUTING_BYTES,
  packMask,
  unpackMask,
  assignments,
  buildIndex,
  findNearby,
  validMask,
  fullMask,
} from './peer-index.js'
import { createProviders } from './providers.js'
import { createDiscovery } from './discovery.js'
import {
  CHUNK,
  LEGACY_FILE_BYTES,
  MAX_CATALOG_BYTES,
  REQUEST_TIMEOUT_MS,
  availability,
  readCatalog,
  readSummaries,
  pieceSlots,
  summary,
  goodHash,
} from './swarm.js'

const INITIAL_RETRY_MS = 1000
const MAX_RETRY_MS = 30000
const RECOVERY_MS = 18000
const CONTROL_BYTES = 256

// A socket being open does not prove that the relay accepts publications.
// Observe Nostr acknowledgements without sending probes or retaining events.
function relayStatus(url, socket) {
  const entry = { host: new URL(url).host, read: false, write: false }
  socket.addEventListener('message', ({ data }) => {
    if (typeof data !== 'string') return
    if (/^\[\s*"(EOSE|EVENT)"/.test(data)) entry.read = true
    if (!/^\[\s*"OK"/.test(data) || data.length > 2048) return
    try {
      const [, , accepted, reason] = JSON.parse(data)
      if (typeof accepted === 'boolean' && !String(reason).startsWith('duplicate:'))
        entry.write = accepted
    } catch {
      // A malformed reply confirms nothing.
    }
  })
  return entry
}

// Ignore download activity when the public summaries have not changed.
function postingsChanged(previous, books, shards) {
  if (
    (!previous.shards && !previous.textShards && !shards) ||
    (!previous.books.size && !books.size)
  )
    return false
  if (previous.shards !== shards || previous.books.size !== books.size) return true
  for (const [id, book] of books) {
    const old = previous.books.get(id)
    if (
      !old ||
      old.name !== book.name ||
      old.title !== book.title ||
      JSON.stringify(old.edition) !== JSON.stringify(book.edition) ||
      old.size !== book.size ||
      old.genre !== book.genre ||
      old.published !== book.published
    )
      return true
  }
  return false
}

// A room owns its actions and direct peers. Late events from a previous
// connection must never remove or update a peer in the replacement room.
export function createPeerNetwork({
  joinRoom,
  community,
  getRelaySockets,
  online,
  conserving = () => false,
  pacedUploads = () => false,
  onSource,
  onChange,
  onSendError,
  onVolunteers = () => {},
  snapshot,
  readPiece,
}) {
  let room, leaving, retryTimer, recoveryTimer
  let delay = INITIAL_RETRY_MS
  let reconnecting = false,
    volunteer = true
  const direct = new Map()
  let rights = {}
  const settings = () => (volunteer && room ? rights : {})

  const sessions = new WeakMap()
  function pollStatus() {
    const relayList = Object.entries(room ? getRelaySockets() : {}).map(([url, socket]) => {
      if (!sessions.has(socket)) sessions.set(socket, relayStatus(url, socket))
      return { ...sessions.get(socket), connected: socket.readyState === 1 }
    })
    const relays = relayList.filter((s) => s.connected).length
    if (relays || direct.size) {
      reconnecting = true
      delay = INITIAL_RETRY_MS
    }
    return { direct: direct.size, relays, relayList, reconnecting }
  }

  function disconnect() {
    clearTimeout(retryTimer)
    retryTimer = null
    clearTimeout(recoveryTimer)
    recoveryTimer = null
    const previous = room
    room = null
    reconnecting = true
    const ids = [...direct.keys()]
    direct.clear()
    previous?.providers?.close()
    previous?.discovery.close()
    if (previous) leaving = previous.session.leave().catch(() => {})
    for (const id of ids) onSource('peer:' + id, null)
    onChange()
  }

  // Trystero retries individual sockets. Replacing a live room on a single
  // relay failure would also interrupt working direct transfers.
  function retry() {
    disconnect()
    if (!online()) return
    retryTimer = setTimeout(() => {
      retryTimer = null
      connect()
    }, delay)
    delay = Math.min(MAX_RETRY_MS, delay * 2)
  }

  async function connect() {
    if (leaving) await leaving
    if (room || !online()) return
    clearTimeout(retryTimer)
    retryTimer = null
    try {
      const session = joinRoom(
        {
          appId: 'openread-p2p-v3',
          identity: 'none',
          maxReceiveBytes: MAX_CATALOG_BYTES + 4 * CHUNK,
        },
        'community',
      )
      room = { session }
      listen(session)
    } catch {
      retry()
      return
    }
    onChange()
  }

  function recover() {
    // Sleep can leave a room looking open even if the underlying route died.
    // Coalesce wake and network events without delaying the original deadline.
    if (!online() || direct.size || recoveryTimer || retryTimer) return
    connect()
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null
      if (room && !direct.size && online()) retry()
    }, RECOVERY_MS)
  }

  // A request function lives for one channel. Remember only the two masks,
  // never a second copy of a peer's catalog.
  const assigned = new WeakMap()
  function announce(target, assignmentsOnly = false) {
    if (!room) return
    const current = room
    current.providers?.changed(!target)
    if (!direct.size) return
    const all = snapshot()
    // Membership changes only redistribute existing listings. A reader with
    // no shared files already sent its capabilities when the channel opened.
    if (assignmentsOnly && !all.books.length && !all.extra.length) return
    // Clients predating large files reject an entire catalog containing one.
    const small = (book) => book.size <= LEGACY_FILE_BYTES
    const legacy = { ...all, books: all.books.filter(small), extra: all.extra.filter(small) }
    const holders = [...direct].filter(([, p]) => p.indexed).map(([id]) => id)
    const reduced = (id) => direct.get(id).reduced
    const masks = assignments(holders, reduced)
    const textHolders = holders.filter((id) => direct.get(id).textVersion)
    const textMasks =
      textHolders.length === holders.length ? masks : assignments(textHolders, reduced)
    const brief = {
      books: [],
      wanted: all.wanted,
      largeFiles: true,
      ...current.providers?.capability(),
      ...(current.providers && {
        indexPages: 1,
        sparseMask: 1,
        ...(settings().publish && { pageSource: true }),
        ...(settings().cache && { pageCache: true }),
        ...(settings().serve && { pageServe: true }),
      }),
      ...(volunteer && conserving() && { shardWeight: 1 }),
      ...(volunteer &&
        (all.books.length || all.extra.length) && {
          pieceSlots: conserving() || pacedUploads() ? 1 : 2,
        }),
      items: [...all.books, ...all.extra].map(summary),
      ...(volunteer ? { volunteer: true, upp: 1, indexVersion: 1, textVersion: 1 } : {}),
    }
    for (const [id, peer] of direct) {
      if (target && target !== id) continue
      const message = volunteer && masks.has(id) ? { ...brief, shards: masks.get(id) } : brief
      if (volunteer && textMasks.has(id)) message.textShards = textMasks.get(id)
      const prior = assigned.get(peer.request)
      if (
        assignmentsOnly &&
        prior &&
        prior.shards === message.shards &&
        prior.textShards === message.textShards
      )
        continue
      const sent = { shards: message.shards, textShards: message.textShards }
      assigned.set(peer.request, sent)
      current.list
        .send(peer.compact !== false ? message : peer.largeFiles ? all : legacy, { target: id })
        .catch(() => {
          if (assigned.get(peer.request) === sent) assigned.delete(peer.request)
          if (room === current) onSendError()
        })
    }
  }

  function listen(session) {
    const active = () => room?.session === session
    session.ready.catch(() => {
      if (active()) retry()
    })
    session.onError(({ code }) => {
      if (active() && code === 'relay-failed' && !direct.size) retry()
    })
    // Admission precedes application decoding. Independent lanes prevent
    // announcements and route changes from spending the transfer allowance.
    const costs = new Map()
    let second, pool
    function admit(id, lane, cost = 1) {
      if (!active() || !direct.has(id)) return false
      const now = Math.floor(performance.now() / 1000)
      if (second !== now) {
        second = now
        pool = { catalogs: 256, bytes: 8 * MAX_CATALOG_BYTES, route: 512, files: 512 }
        costs.clear()
      }
      const local = costs.get(id) ?? {
        catalogs: 32,
        bytes: 2 * MAX_CATALOG_BYTES,
        route: 64,
        files: 128,
      }
      if (cost > local[lane] || cost > pool[lane]) return false
      pool[lane] -= cost
      local[lane] -= cost
      costs.set(id, local)
      return true
    }
    const list = session.makeAction('catalog')
    const piece = session.makeAction('piece', { kind: 'request' })
    const have = session.makeAction('have')
    const manifest = session.makeAction('manifest', { kind: 'request' })
    manifest.onReceive(({ peerId, kind, byteLength }) =>
      kind === 'request'
        ? byteLength <= CONTROL_BYTES && admit(peerId, 'files')
        : byteLength <= 96 * 1024,
    )
    manifest.onRequest(async (id) => {
      if (!active() || !goodHash(id)) throw Error('Invalid manifest request')
      const { books, extra } = snapshot()
      const book = [...books, ...extra].find((b) => b.id === id)
      if (!book) throw Error('Book withdrawn')
      return book
    })
    function routeAction(name, field, key) {
      const action = session.makeAction(name)
      action.onReceive(
        ({ peerId, byteLength }) =>
          byteLength > 0 && byteLength <= ROUTING_BYTES && admit(peerId, 'route'),
      )
      action.onMessage((bytes, { peerId }) => {
        const peer = direct.get(peerId)
        if (!active() || !peer || (name === 'textRouting' && !peer.textVersion)) return
        const mask = unpackMask(bytes, peer.sparseMask)
        if (!mask || peer[field]?.every((b, i) => b === mask[i])) return
        if (peer[field]) peer[key] = {}
        peer[field] = mask
        if (peer.volunteer) onVolunteers()
      })
      const sent = new WeakMap()
      return (peer, target, mask, force) => {
        const previous = !force && sent.get(peer.request)
        // A legacy peer already treats unknown coverage as searchable. Only
        // omit the first empty bitmap. Always send later clears and resyncs.
        if (!force && !previous && !peer.sparseMask && !mask.some(Boolean)) return
        if (previous && (previous === mask || previous.every((b, i) => b === mask[i]))) return
        sent.set(peer.request, mask)
        action.send(peer.sparseMask ? packMask(mask) : mask, { target }).catch(() => {
          if (sent.get(peer.request) === mask) sent.delete(peer.request)
        })
      }
    }
    const sendRouting = routeAction('routing', 'coverage', 'routeKey')
    const sendText = routeAction('textRouting', 'textCoverage', 'textRouteKey')
    let textIndex = buildTextIndex([])
    let index = buildIndex([])
    function publishRoutes(target, force = false) {
      if (!active() || !volunteer || !direct.size) return
      for (const [id, peer] of direct) {
        if ((target && id !== target) || !peer.indexed) continue
        sendRouting(peer, id, index.coverage, force)
        if (peer.textVersion) sendText(peer, id, textIndex.coverage, force)
      }
    }
    room.reindex = (force = false) => {
      index = buildIndex(volunteer ? direct : [])
      textIndex = buildTextIndex(volunteer ? direct : [])
      publishRoutes(null, force)
    }
    if (community)
      room.providers = createProviders({
        session,
        direct,
        community,
        settings,
        conserving,
        onPages: onVolunteers,
        snapshot,
        volunteering: () => volunteer && active(),
      })
    room.discovery = createDiscovery({
      textPage: (term, exclude, after) => textIndex.page(term, exclude, after),
      lookup(query, exclude, limit) {
        const hits = index.find(query, exclude, limit)
        return hits.length ? hits : findNearby(direct, query, exclude, limit)
      },
      session,
      joinRoom,
      direct,
      snapshot,
      readPiece,
      onSource,
      volunteering: () => volunteer && active(),
    })
    room.list = list
    function update(peerId, data) {
      const source = {
        ...data,
        request:
          direct.get(peerId)?.request ??
          ((id, index, signal) =>
            piece.request(
              { id, index },
              { target: peerId, timeoutMs: REQUEST_TIMEOUT_MS, signal },
            )),
      }
      direct.set(peerId, source)
      onSource('peer:' + peerId, source)
    }
    list.onReceive(
      ({ peerId, byteLength }) =>
        byteLength <= MAX_CATALOG_BYTES &&
        admit(peerId, 'catalogs') &&
        admit(peerId, 'bytes', byteLength),
    )
    list.onMessage((state, { peerId }) => {
      if (!active() || !direct.has(peerId)) return
      const compact = Array.isArray(state?.items)
      const data = compact
        ? {
            books: readSummaries(state.items),
            wanted: goodHash(state.wanted) ? state.wanted : '',
            manifest: (id, signal) =>
              manifest.request(id, { target: peerId, timeoutMs: REQUEST_TIMEOUT_MS, signal }),
          }
        : readCatalog(state)
      if (!data?.books) return
      if (data.books.size) community?.listed?.()
      const previous = direct.get(peerId)
      const largeFiles = state.largeFiles === true
      const accepts = compact && state.volunteer === true
      const indexed = accepts && state.indexVersion === 1
      const reduced = indexed && state.upp === 1 && state.shardWeight === 1
      const textVersion = indexed && state.textVersion === 1
      const textShards = textVersion && validMask(state.textShards) ? state.textShards : null
      let shards = null
      if (accepts && !indexed) shards = fullMask
      if (indexed && validMask(state.shards)) shards = state.shards
      const pages = compact && state.indexPages === 1
      const sameRoute = previous.volunteer && previous.textVersion === textVersion
      update(peerId, {
        ...data,
        largeFiles,
        compact,
        indexPages: pages ? 1 : undefined,
        sparseMask: compact && state.sparseMask === 1,
        pageSource: pages && accepts && state.pageSource === true,
        pageCache: pages && accepts && state.pageCache === true,
        pageServe: pages && accepts && state.pageServe === true,
        volunteer: accepts,
        pieceSlots: accepts ? pieceSlots(state) : undefined,
        textVersion,
        textShards,
        textCoverage: textVersion ? previous.textCoverage : undefined,
        providerKey:
          accepts && state.providers === 1 && goodHash(state.providerKey)
            ? state.providerKey
            : undefined,
        textRouteKey: textVersion ? (previous.textRouteKey ?? {}) : undefined,
        routeKey: accepts ? (sameRoute ? previous.routeKey : {}) : undefined,
        indexed,
        reduced,
        shards,
        coverage: accepts ? previous.coverage : undefined,
      })
      room.providers?.update(peerId, previous.providerKey)
      if (
        volunteer &&
        ((previous.textShards ?? null) !== textShards ||
          postingsChanged(previous, data.books, shards))
      )
        room.reindex()
      else if (
        volunteer &&
        ((indexed && !previous.indexed) || (textVersion && !previous.textVersion))
      )
        publishRoutes(peerId)
      if (
        !!previous.indexed !== indexed ||
        !!previous.textVersion !== textVersion ||
        !!previous.reduced !== reduced
      )
        announce(null, true)
      if (previous.volunteer && !accepts) room.discovery.withdraw(peerId)
      if (
        (accepts ? !sameRoute : previous.volunteer) ||
        previous.pageServe !== direct.get(peerId).pageServe
      )
        onVolunteers()
      // v1 ignores items. Reply once with the supported full manifests.
      if (!compact && (previous.compact === undefined || (largeFiles && !previous.largeFiles)))
        announce(peerId)
    })
    have.onReceive(({ byteLength }) => byteLength <= CONTROL_BYTES)
    have.onMessage((update, { peerId }) => {
      if (!active()) return
      const source = direct.get(peerId)
      const partial = source?.partial
      if (
        !partial ||
        update?.id !== partial.book.id ||
        !availability(update.mask, partial.book.parts.length)
      )
        return
      partial.have = update.mask
      onSource('peer:' + peerId, source)
    })
    piece.onReceive(({ peerId, kind, byteLength }) =>
      kind === 'request'
        ? byteLength <= CONTROL_BYTES && admit(peerId, 'files')
        : byteLength <= CHUNK,
    )
    piece.onRequest(async (request, { signal } = {}) => {
      if (!active()) throw Error('Room closed')
      const data = await readPiece(request ?? {}, signal, active)
      if (!active()) throw Error('Room closed')
      return data
    })
    session.onPeerJoin(({ peerId }) => {
      if (!active()) return
      clearTimeout(recoveryTimer)
      recoveryTimer = null
      update(peerId, { books: new Map() })
      announce(peerId)
    })
    session.onPeerLeave(({ peerId }) => {
      if (!active()) return
      const departed = direct.get(peerId)
      direct.delete(peerId)
      room.providers?.update(peerId)
      onSource('peer:' + peerId, null)
      if (volunteer && (departed?.shards || departed?.textShards) && departed.books.size)
        room.reindex()
      if (departed?.indexed) announce(null, true)
      if (departed?.volunteer) {
        room.discovery.withdraw(peerId)
        onVolunteers()
      }
    })
  }
  return {
    connect,
    disconnect,
    recover,
    announce,
    pollStatus,
    get volunteering() {
      return volunteer
    },
    get indexRights() {
      return { ...rights }
    },
    setIndexRights({ publish, cache, serve }) {
      if (!volunteer || !room) return
      rights = { publish: publish === true, cache: cache === true, serve: serve === true }
      room.providers?.permissionsChanged()
      announce()
    },
    get hasPages() {
      return !!room?.providers && (!!rights.cache || [...direct.values()].some((p) => p.pageServe))
    },
    lookupPages(query, signal) {
      return room?.providers?.lookupPages(query, signal) ?? Promise.resolve(false)
    },
    setVolunteer(value) {
      if (volunteer === value) return
      volunteer = value === true
      if (!volunteer) {
        rights = {}
        room?.providers?.withdraw()
        room?.discovery.clearIncoming()
      }
      // Peers discard routing hints while this tab is opted out. Restore the
      // capability first, then resend even unchanged masks on the same channel.
      announce()
      room?.reindex(volunteer)
    },
    lookupProviders(digest, signal) {
      return room?.providers?.lookup(digest, signal) ?? Promise.resolve(false)
    },
    finishDiscovery() {
      room?.discovery.finish()
    },
    get discovery() {
      return [...direct.values()].some((s) => s.volunteer) ? room?.discovery : null
    },
    get connected() {
      return !!room
    },
  }
}
