import { appendCatalogPage } from './stream.js'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure'
import { v2 } from 'nostr-tools/nip44'
import { CHUNK, goodHash, readSummaries, REQUEST_TIMEOUT_MS } from './swarm.js'
import { matchesBook } from './library.js'

const topic = 'openread-rtc-v1'
const urls = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net']
const iceServers = ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'].map(
  (urls) => ({ urls }),
)
const decoder = new TextDecoder('utf-8', { fatal: true })

export function signalEvent(raw, recipient, allow = () => true) {
  if (typeof raw !== 'string' || raw.length > 32768) return
  try {
    const frame = JSON.parse(raw)
    if (!Array.isArray(frame) || frame.length !== 3) return
    const [action, sub, e] = frame
    if (
      action !== 'EVENT' ||
      sub !== topic ||
      !Number.isSafeInteger(e.created_at) ||
      Math.abs(Date.now() / 1000 - e.created_at) > 30 ||
      !goodHash(e.pubkey) ||
      !goodHash(e.id) ||
      typeof e.sig !== 'string' ||
      !/^[a-f0-9]{128}$/.test(e.sig) ||
      Object.keys(e).length !== 7 ||
      !Array.isArray(e.tags) ||
      e.tags.length !== 1
    )
      return
    const tag =
      e.kind === 20744 && e.content === ''
        ? ['t', topic]
        : e.kind === 20746
          ? ['p', recipient]
          : null
    if (tag && JSON.stringify(e.tags[0]) === JSON.stringify(tag) && allow(e) && verifyEvent(e))
      return e
  } catch {
    /* Ignore unrelated and malformed relay messages. */
  }
}

// One ordered, reliable stream. Each response echoes the request number.
export function requests(dc, close) {
  let seq = 0
  const pending = new Map()
  dc.binaryType = 'arraybuffer'
  dc.onmessage = ({ data }) => {
    if (!(data instanceof ArrayBuffer) || data.byteLength < 5 || data.byteLength > 16384)
      return close()
    const id = new DataView(data).getUint32(0)
    const request = pending.get(id)
    if (!request) return
    const bytes = new Uint8Array(data, 5)
    const flag = new Uint8Array(data)[4]
    request.size += bytes.length
    if (flag > 2 || (!flag && !bytes.length) || request.size > request.limit) return close()
    request.parts.push(bytes)
    if (!flag) return
    if (flag === 2) return request.finish(Error('Unavailable'))
    const result = new Uint8Array(request.size)
    let offset = 0
    for (const part of request.parts) {
      result.set(part, offset)
      offset += part.length
    }
    request.finish(null, result)
  }
  function call(op, params, signal) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted()
      if (dc.readyState !== 'open' || pending.size >= 12) throw Error('Channel unavailable')
      const id = ++seq
      const abort = () => finish(signal.reason)
      const timer = setTimeout(() => finish(Error('Host timed out')), REQUEST_TIMEOUT_MS)
      function finish(error, result) {
        clearTimeout(timer)
        pending.delete(id)
        signal?.removeEventListener('abort', abort)
        if (error) reject(error)
        else resolve(result)
      }
      pending.set(id, {
        finish,
        size: 0,
        parts: [],
        limit: op === 'piece' ? CHUNK : op === 'ping' ? 64 : op === 'presence' ? 4096 : 96 * 1024,
      })
      signal?.addEventListener('abort', abort, { once: true })
      try {
        dc.send(JSON.stringify({ op, seq: id, ...params }))
      } catch (error) {
        finish(error)
      }
    })
  }
  return {
    call,
    stop() {
      for (const request of pending.values()) request.finish(Error('Host disconnected'))
    },
  }
}

// Unsolicited hosts can announce arbitrary sizes. Keep search available above the automatic budget.
export async function rtcCatalog(call, revision, progress) {
  const snapshot = { books: new Map(), next: 0 }
  let budget = 32 * 1024 * 1024
  do {
    const bytes = await call('catalog', { page: snapshot.next })
    budget -= bytes.length
    if (budget < 0) return null
    appendCatalogPage(snapshot, JSON.parse(decoder.decode(bytes)))
    if (snapshot.revision !== revision) throw Error('Catalog changed')
    if (snapshot.next === 1 || snapshot.next % 10 === 0) progress(snapshot.next, snapshot.pages)
    // Leave room for transfers and heartbeats under the 256 request/s channel limit.
    if (snapshot.next % 100 === 0) await new Promise((resolve) => setTimeout(resolve, 500))
  } while (snapshot.next < snapshot.pages)
  return snapshot.books
}

function sourceFor(key, call, update, sync, progress) {
  let complete, skipped

  const lookup = async (query, signal) => {
    const result = await call('search', { query }, signal)
    const books = readSummaries(JSON.parse(decoder.decode(result)))
    if (!books || [...books.values()].some((b) => !matchesBook(b, query)))
      throw Error('Invalid results')
    return books
  }
  const source = {
    rtcHost: key,
    ephemeral: true,
    lookup,
    request: (id, index, signal) => call('piece', { id, index }, signal),
    manifest: async (id, signal) =>
      JSON.parse(decoder.decode(await call('manifest', { id }, signal))),
    async search(query, signal) {
      if (complete) return
      const revision = source.revision
      const books = query ? await lookup(query, signal) : new Map()
      if (!signal.aborted && !complete && revision === source.revision)
        update({ ...source, books, searched: query })
      return books.size
    },
  }
  return async () => {
    const revision = decoder.decode(await call('ping', {}))
    if (!goodHash(revision)) throw Error('Invalid revision')
    if (source.revision === revision && (complete || skipped === revision)) return
    if (!complete && source.revision !== revision) {
      source.revision = revision
      update({ ...source, books: new Map() })
    }
    if (!sync(revision)) {
      if (complete) {
        complete = null
        source.revision = revision
        update({ ...source, books: new Map() })
      }
      return
    }
    const report = (next, pages) => {
      if (!complete) progress(next, pages)
    }
    report(0, 0)
    try {
      const books = await rtcCatalog(call, revision, report)
      if (!books && !complete) {
        skipped = revision
        return
      }
      source.revision = revision
      complete = books
      if (!books) skipped = revision
      update({ ...source, books: books || new Map(), synced: !!books })
    } catch {
      // Keep the last verified snapshot until the next heartbeat retries a changed catalog.
    } finally {
      progress(null)
    }
  }
}

function connect(key, secret, publish, update, remove, shouldSync, progress, hints) {
  const conversation = v2.utils.getConversationKey(secret, key)
  const pc = new RTCPeerConnection({ iceServers })
  const dc = pc.createDataChannel(topic)
  const { call, stop } = requests(dc, close)
  let heartbeat,
    offer,
    supportsCatalog = false,
    supportsPresence = false,
    nextSample = 0,
    closed = false
  const timeout = setTimeout(close, 25000)
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    clearInterval(heartbeat)
    stop()
    pc.close()
    remove()
  }
  pc.onconnectionstatechange = () => {
    if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) close()
  }
  dc.onerror = dc.onclose = close
  function sample() {
    if (!supportsPresence || closed || dc.readyState !== 'open' || Date.now() < nextSample) return
    nextSample = Date.now() + 15000
    call('presence', {})
      .then((bytes) => {
        if (!closed) hints(JSON.parse(decoder.decode(bytes)))
      })
      .catch(() => {}) // Optional discovery must not block the host's own catalog.
  }
  dc.onopen = () => {
    if (closed) return
    clearTimeout(timeout)
    const check = sourceFor(
      key,
      call,
      (source) => {
        if (!closed) update(source)
      },
      (revision) => supportsCatalog && shouldSync(revision),
      (next, pages) => {
        if (!closed) progress(next, pages)
      },
    )
    let pending = false
    const ping = async () => {
      if (pending || closed) return
      pending = true
      try {
        await check()
      } catch {
        close()
      } finally {
        pending = false
      }
    }
    ping()
    sample()
    heartbeat = setInterval(ping, 10000)
  }
  async function send() {
    await pc.setLocalDescription(await pc.createOffer())
    if (pc.iceGatheringState !== 'complete')
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 4000)
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete') {
            clearTimeout(timer)
            resolve()
          }
        }
      })
    if (closed) return
    offer = finalizeEvent(
      {
        kind: 20745,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', key]],
        content: v2.encrypt(pc.localDescription.sdp, conversation),
      },
      secret,
    )
    publish(offer)
  }
  send().catch(close)
  return {
    close,
    sample,
    answer(e) {
      if (!offer || closed) return
      const data = JSON.parse(v2.decrypt(e.content, conversation))
      if (data.offer !== offer.id || typeof data.sdp !== 'string' || data.sdp.length > 12288) return
      const media = data.sdp.match(/^m=.*$/gm)
      if (
        media?.length !== 1 ||
        !/^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel$/.test(media[0]) ||
        (data.sdp.match(/^a=candidate:/gm)?.length ?? 0) > 32
      )
        return
      supportsCatalog = data.catalog === true
      supportsPresence = data.presence === true
      offer = null
      pc.setRemoteDescription({ type: 'answer', sdp: data.sdp }).catch(close)
    },
  }
}

// Independent of Trystero's private room framing. No address from an event is fetched.
export function rtcHosts(onSource, shouldSync, progress, getWanted = () => null) {
  const sockets = new Map(),
    peers = new Map(),
    candidates = new Map(),
    tried = new Set()
  let query = '',
    deadline = 0,
    rotation
  let secret,
    recipient,
    timer,
    enabled = false
  let paused = false
  let budget = 0,
    answerBudget = 0,
    dialBudget = 0,
    hintBudget = 0,
    windowStart = -Infinity
  function refill() {
    if (Date.now() - windowStart >= 5000) {
      budget = 48
      answerBudget = 16
      dialBudget = 8
      hintBudget = 16
      windowStart = Date.now()
    }
  }
  function receive({ data }) {
    refill()
    if (!secret || !/^\[\s*"EVENT"/.test(data)) return
    const e = signalEvent(data, recipient, ({ kind, pubkey }) =>
      kind === 20746 ? peers.has(pubkey) && answerBudget-- > 0 : budget-- > 0,
    )
    if (!e) return
    if (e.kind === 20744) return remember(e)
    try {
      peers.get(e.pubkey)?.answer(e)
    } catch {
      /* Ignore invalid ciphertext. */
    }
  }
  function hints(events) {
    if (!Array.isArray(events) || events.length > 4) return
    refill()
    for (const event of events) {
      if (hintBudget <= 0) return
      if (event?.kind !== 20744) continue
      hintBudget--
      const e = signalEvent(JSON.stringify(['EVENT', topic, event]), recipient)
      if (e) remember(e)
    }
  }
  function prune() {
    const now = Date.now()
    // Keep expired future-dated timestamps as replay guards until the signature ages out.
    for (const [key, entry] of candidates)
      if (Math.abs(now / 1000 - entry.at) > 30) candidates.delete(key)
  }
  function remember({ pubkey: key, created_at: at }) {
    prune()
    if (key === recipient || candidates.get(key)?.at >= at) return
    if (!candidates.has(key) && candidates.size >= 32) return
    candidates.set(key, { at, expires: Date.now() + 30000 })
    fill()
    schedule()
  }
  function fill() {
    if (!secret) return
    refill()
    prune()
    for (const [key, entry] of candidates) {
      if (peers.size >= 4 || !dialBudget) return
      if (!entry.used && Date.now() <= entry.expires && !peers.has(key)) dial(key, entry)
    }
  }
  function schedule() {
    if (!secret || !query || rotation || !peers.size || tried.size >= 16 || Date.now() >= deadline)
      return
    rotation = setTimeout(() => {
      rotation = null
      refill()
      if (!query || getWanted() || !dialBudget || Date.now() >= deadline) return
      prune()
      const next = [...candidates].find(
        ([key, entry]) =>
          !entry.used && Date.now() <= entry.expires && !peers.has(key) && !tried.has(key),
      )
      // Only replace a proven miss. Pending connections and slow searches keep their slots.
      let victim
      for (const peer of peers.values()) {
        const { source } = peer
        if (!source || (!source.synced && source.searched !== query)) continue
        if (peer.checked !== query) {
          peer.hit = false
          for (const book of source.books.values()) {
            if (matchesBook(book, query)) {
              peer.hit = true
              break
            }
          }
          peer.checked = query
        }
        if (peer.hit) return
        victim ??= peer
      }
      if (!victim) return
      if (!next) {
        for (const peer of peers.values()) peer.sample()
        return
      }
      for (const key of peers.keys()) tried.add(key)
      tried.add(next[0])
      if (peers.size === 4) victim.close()
      dial(...next)
      schedule()
    }, 3000)
  }
  function dial(key, entry) {
    dialBudget--
    entry.used = true
    try {
      const id = 'rtc:' + key
      const peer = connect(
        key,
        secret,
        (event) => {
          for (const { socket } of sockets.values())
            if (socket.readyState === 1) socket.send(JSON.stringify(['EVENT', event]))
        },
        (source) => {
          peer.source = source
          peer.checked = null
          onSource(id, source)
          schedule()
        },
        () => {
          peers.delete(key)
          onSource(id, null)
          progress(id, null)
          if (secret) queueMicrotask(fill)
        },
        shouldSync,
        (next, pages) => progress(id, next, pages),
        hints,
      )
      peers.set(key, peer)
    } catch {
      /* A failed RTC setup leaves the slot available. */
    }
  }
  function maintain() {
    if (!enabled || paused || !navigator.onLine) return
    fill()
    schedule()
    if (!secret) {
      deadline = Date.now() + 45000
      secret = generateSecretKey()
      recipient = getPublicKey(secret)
    }
    for (const url of urls) {
      const current = sockets.get(url)
      if (current && current.socket.readyState < 2 && Date.now() - current.since < 60000) continue
      current?.socket.close()
      try {
        const socket = new WebSocket(url)
        const entry = {
          socket,
          since: Date.now(),
          host: new URL(url).host,
          read: false,
          write: false,
        }
        sockets.set(url, entry)
        socket.onopen = () =>
          socket.send(
            JSON.stringify([
              'REQ',
              topic,
              { '#t': [topic], kinds: [20744] },
              { '#p': [recipient], kinds: [20746] },
            ]),
          )
        socket.onmessage = (message) => {
          if (
            sockets.get(url) !== entry ||
            typeof message.data !== 'string' ||
            message.data.length > 32768
          )
            return
          entry.since = Date.now()
          if (/^\[\s*"(EOSE|EVENT)"/.test(message.data)) entry.read = true
          if (/^\[\s*"OK",\s*"[a-f0-9]{64}",\s*true/.test(message.data)) entry.write = true
          receive(message)
        }
      } catch {
        /* Retry on the next tick. */
      }
    }
  }
  function stop() {
    secret = recipient = null
    deadline = 0
    clearTimeout(rotation)
    rotation = null
    candidates.clear()
    tried.clear()
    for (const { socket } of sockets.values()) socket.close()
    sockets.clear()
    for (const peer of peers.values()) peer.close()
  }
  return {
    query(text) {
      if (text === query) return
      query = text
      deadline = Date.now() + 45000
      tried.clear()
      clearTimeout(rotation)
      rotation = null
      schedule()
    },
    configure(value) {
      enabled = value
      clearInterval(timer)
      if (!enabled) return stop()
      maintain()
      timer = setInterval(maintain, 10000)
    },
    relays: () =>
      [...sockets.values()].map(({ host, read, write, socket }) => ({
        host,
        read,
        write,
        connected: socket.readyState === 1,
      })),
    resume() {
      paused = false
      maintain()
    },
    pause() {
      paused = true
      stop()
    },
  }
}
