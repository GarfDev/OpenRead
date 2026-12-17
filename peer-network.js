import {
  CHUNK,
  LEGACY_FILE_BYTES,
  MAX_CATALOG_BYTES,
  REQUEST_TIMEOUT_MS,
  availability,
  readCatalog,
} from './swarm.js'

const INITIAL_RETRY_MS = 1000
const MAX_RETRY_MS = 30000
const RECOVERY_MS = 18000
const CONTROL_BYTES = 256

// A room owns its actions and direct peers. Late events from a previous
// connection must never remove or update a peer in the replacement room.
export function createPeerNetwork({
  joinRoom,
  getRelaySockets,
  online,
  onSource,
  onChange,
  onSendError,
  snapshot,
  readPiece,
}) {
  let room, leaving, retryTimer, recoveryTimer
  let delay = INITIAL_RETRY_MS
  let reconnecting = false
  const direct = new Map()

  function pollStatus() {
    const relays = room
      ? Object.values(getRelaySockets()).filter((s) => s.readyState === 1).length
      : 0
    if (relays || direct.size) {
      reconnecting = true
      delay = INITIAL_RETRY_MS
    }
    return { direct: direct.size, relays, reconnecting }
  }

  function disconnect() {
    clearTimeout(retryTimer)
    clearTimeout(recoveryTimer)
    const previous = room
    room = null
    reconnecting = true
    const ids = [...direct.keys()]
    direct.clear()
    if (previous) leaving = previous.session.leave().catch(() => {})
    for (const id of ids) onSource('peer:' + id, null)
    onChange()
  }

  // Trystero retries individual sockets. Replacing a live room on a single
  // relay failure would also interrupt working direct transfers.
  function retry() {
    disconnect()
    if (!online()) return
    retryTimer = setTimeout(connect, delay)
    delay = Math.min(MAX_RETRY_MS, delay * 2)
  }

  async function connect() {
    if (leaving) await leaving
    if (room || !online()) return
    clearTimeout(retryTimer)
    try {
      const session = joinRoom(
        {
          appId: 'openread-p2p-v3',
          identity: 'none',
          maxUsers: 10,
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
    connect()
    clearTimeout(recoveryTimer)
    recoveryTimer = setTimeout(() => {
      if (room && !direct.size && online()) retry()
    }, RECOVERY_MS)
  }

  function announce(target) {
    if (!room || !direct.size) return
    const current = room
    const all = snapshot()
    // Clients predating large files reject an entire catalog containing one.
    const small = (book) => book.size <= LEGACY_FILE_BYTES
    const legacy = { ...all, books: all.books.filter(small), extra: all.extra.filter(small) }
    for (const [id, peer] of direct) {
      if (target && target !== id) continue
      current.list.send(peer.largeFiles ? all : legacy, { target: id }).catch(() => {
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
    const list = session.makeAction('catalog')
    const piece = session.makeAction('piece', { kind: 'request' })
    const have = session.makeAction('have')
    room.list = list
    function update(peerId, data) {
      const source = {
        ...data,
        request: (id, index, signal) =>
          piece.request({ id, index }, { target: peerId, timeoutMs: REQUEST_TIMEOUT_MS, signal }),
      }
      direct.set(peerId, source)
      onSource('peer:' + peerId, source)
    }
    list.onReceive(({ byteLength }) => byteLength <= MAX_CATALOG_BYTES)
    list.onMessage((state, { peerId }) => {
      if (!active() || !direct.has(peerId)) return
      const data = readCatalog(state)
      if (!data) return
      const largeFiles = state.largeFiles === true
      const upgraded = largeFiles && !direct.get(peerId).largeFiles
      update(peerId, { ...data, largeFiles })
      if (upgraded) {
        const { books, extra } = snapshot()
        if ([...books, ...extra].some((book) => book.size > LEGACY_FILE_BYTES)) announce(peerId)
      }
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
    piece.onReceive(
      ({ kind, byteLength }) => byteLength <= (kind === 'request' ? CONTROL_BYTES : CHUNK),
    )
    piece.onRequest(async (request) => {
      if (!active()) throw Error('Room closed')
      const data = await readPiece(request ?? {})
      if (!active()) throw Error('Room closed')
      return data
    })
    session.onPeerJoin(({ peerId }) => {
      if (!active()) return
      clearTimeout(recoveryTimer)
      update(peerId, { books: new Map() })
      announce(peerId)
    })
    session.onPeerLeave(({ peerId }) => {
      if (!active()) return
      direct.delete(peerId)
      onSource('peer:' + peerId, null)
    })
  }
  return {
    connect,
    disconnect,
    recover,
    announce,
    pollStatus,
    get connected() {
      return !!room
    },
  }
}
