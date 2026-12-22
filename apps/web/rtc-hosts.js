import { appendCatalogPage } from './stream.js'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure'
import { v2 } from 'nostr-tools/nip44'
import { CHUNK, goodHash, pieceSlots, readSummaries, REQUEST_TIMEOUT_MS } from './swarm.js'
import { matchesBook } from './library.js'

const topic = 'openread-rtc-v1'
const urls = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net']
const iceServers = ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'].map(
  (urls) => ({ urls }),
)
const decoder = new TextDecoder('utf-8', { fatal: true })
// Read-only like a full bitmap. Saturated peers share the same positive mask.
const saturatedRouting = new Uint8Array(1024).fill(0xff)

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
        limit:
          op === 'piece'
            ? CHUNK
            : op === 'ping'
              ? 64
              : op === 'presence' || op === 'routing' || op === 'routing2'
                ? 4096
                : 96 * 1024,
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

const CATALOG_BYTES = 32 * 1024 * 1024

// Keep queued hosts searchable and their heartbeats independent of catalog traffic.
function catalogPool() {
  const waiting = new Set()
  let active = 0
  function drain() {
    while (active < 2 && waiting.size) {
      const run = waiting.values().next().value
      waiting.delete(run)
      active++
      run().finally(() => {
        active--
        drain()
      })
    }
  }
  return {
    free: CATALOG_BYTES,
    enqueue(run) {
      waiting.add(run)
      drain()
    },
    cancel: (run) => waiting.delete(run),
  }
}

export async function rtcCatalog(call, revision, progress, reserve = () => true) {
  const snapshot = { books: new Map(), next: 0 }
  let budget = CATALOG_BYTES
  do {
    const bytes = await call('catalog', { page: snapshot.next })
    budget -= bytes.length
    if (!reserve(bytes.length) || budget < 0) return null
    appendCatalogPage(snapshot, JSON.parse(decoder.decode(bytes)))
    if (snapshot.revision !== revision) throw Error('Catalog changed')
    if (snapshot.next === 1 || snapshot.next % 10 === 0) progress(snapshot.next, snapshot.pages)
    if (snapshot.next % 100 === 0) await new Promise((resolve) => setTimeout(resolve, 500))
  } while (snapshot.next < snapshot.pages)
  return snapshot.books
}

function sourceFor(key, call, update, sync, progress, pool, routingOp, searchOp, slots) {
  let complete,
    latest,
    running = false,
    closed = false,
    retained = 0,
    required = 0

  const lookup = async (query, signal) => {
    const op = searchOp === 'search2' && goodHash(query) ? 'search' : searchOp
    const result = await call(op, { query }, signal)
    const books = readSummaries(JSON.parse(decoder.decode(result)))
    if (
      !books ||
      [...books.values()].some((b) => (goodHash(query) ? b.id !== query : !matchesBook(b, query)))
    )
      throw Error('Invalid results')
    return books
  }
  const source = {
    rtcHost: key,
    pieceSlots: slots,
    ephemeral: true,
    lookup,
    request: (id, index, signal) => call('piece', { id, index }, signal),
    manifest: async (id, signal) =>
      JSON.parse(decoder.decode(await call('manifest', { id }, signal))),
    async search(query, signal) {
      if (complete) return
      const revision = source.revision
      const books = query ? await lookup(query, signal) : new Map()
      if (!signal.aborted && !complete && revision === latest)
        update({ ...source, books, searched: query })
      return books.size
    },
  }
  function release() {
    pool.free += retained
    retained = 0
    complete = null
  }
  async function load() {
    const revision = latest
    let staged = 0
    const report = (next, pages) => {
      if (!complete) progress(next, pages)
    }
    try {
      if (!pool.free || pool.free < required || !sync(revision)) return
      report(0, 0)
      const books = await rtcCatalog(call, revision, report, (size) => {
        if (closed || latest !== revision) return false
        if (size > pool.free) {
          required = staged + size
          return false
        }
        pool.free -= size
        staged += size
        return true
      })
      if (closed || latest !== revision || (!books && !complete)) return
      release()
      source.revision = revision
      if (books) {
        complete = books
        retained = staged
        staged = 0
      }
      update({ ...source, books: books || new Map(), synced: !!books })
    } catch {
      // A failed import leaves direct search available until the next heartbeat.
    } finally {
      pool.free += staged
      running = false
      progress(null)
    }
  }
  async function check() {
    const revision = decoder.decode(await call('ping', {}))
    if (closed) return
    if (!goodHash(revision)) throw Error('Invalid revision')
    if (latest !== revision) {
      latest = revision
      required = 0
      release()
      source.routing = undefined
      if (routingOp) {
        try {
          const bytes = await call(routingOp, {}, AbortSignal.timeout(1500))
          const saturated = routingOp === 'routing2' && bytes.length === 65 && bytes[64] === 0xff
          if (
            (saturated || bytes.length === 1088) &&
            decoder.decode(bytes.subarray(0, 64)) === revision
          )
            source.routing = saturated ? saturatedRouting : bytes.subarray(64)
        } catch {
          // A legacy, busy or changing host remains eligible for direct search.
        }
        if (closed) return
      }
    }
    if (source.revision === revision && complete) return
    const allowed = sync(revision)
    if (source.revision !== revision) {
      source.revision = revision
      update({ ...source, books: new Map() })
    }
    if (allowed && !running && pool.free >= required && pool.free > 0) {
      running = true
      pool.enqueue(load)
    }
  }
  return {
    check,
    close() {
      closed = true
      pool.cancel(load)
      release()
    },
  }
}

function connect(
  key,
  secret,
  publish,
  update,
  remove,
  shouldSync,
  progress,
  hints,
  pool,
  queueSample,
  turnServers,
) {
  const conversation = v2.utils.getConversationKey(secret, key)
  const gatherMs = turnServers.length ? 8000 : 4000
  const pc = new RTCPeerConnection({
    iceServers: [...iceServers, ...turnServers],
  })
  const dc = pc.createDataChannel(topic)
  const { call, stop } = requests(dc, close)
  let heartbeat,
    source,
    offer,
    supportsCatalog = false,
    supportsPresence = false,
    searchOp = 'search',
    slots,
    routingOp,
    nextSample = 0,
    closed = false
  const timeout = setTimeout(close, 25000)
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    clearInterval(heartbeat)
    source?.close()
    stop()
    pc.close()
    remove()
  }
  pc.onconnectionstatechange = () => {
    if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) close()
  }
  dc.onerror = dc.onclose = close
  function sample(expanding) {
    if (nextSample && !expanding) return
    if (!supportsPresence || closed || dc.readyState !== 'open' || Date.now() < nextSample) return
    nextSample = Date.now() + 15000
    call('presence', {})
      .then((bytes) => {
        if (!closed) hints(JSON.parse(decoder.decode(bytes)))
      })
      .catch(() => {}) // Optional discovery must not block the host's own catalog.
    return true
  }
  dc.onopen = () => {
    if (closed) return
    clearTimeout(timeout)
    source = sourceFor(
      key,
      call,
      (source) => {
        if (!closed) update(source)
      },
      (revision) => supportsCatalog && shouldSync(revision),
      (next, pages) => {
        if (!closed) progress(next, pages)
      },
      pool,
      routingOp,
      searchOp,
      slots,
    )
    let pending = false
    const ping = async () => {
      if (pending || closed) return
      pending = true
      try {
        await source.check()
      } catch {
        close()
      } finally {
        pending = false
      }
    }
    ping()
    if (supportsPresence) queueSample(sample)
    heartbeat = setInterval(ping, 10000)
  }
  async function send() {
    await pc.setLocalDescription(await pc.createOffer())
    if (pc.iceGatheringState !== 'complete')
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, gatherMs)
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
    awaiting: () => !!offer,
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
      searchOp = data.upp === 1 ? 'lookup' : data.textSearch === 1 ? 'search2' : 'search'
      slots = pieceSlots(data)
      supportsCatalog = data.catalog === true
      supportsPresence = data.presence === true
      if (data.routing === 1) routingOp = data.routingCompact === 1 ? 'routing2' : 'routing'
      offer = null
      pc.setRemoteDescription({ type: 'answer', sdp: data.sdp }).catch(close)
    },
  }
}

// Independent of Trystero's private room framing. No address from an event is fetched.
export function rtcHosts(
  onSource,
  shouldSync,
  progress,
  turnServers = [],
  getRelay = () => '',
  candidatesChanged = () => {},
) {
  const sockets = new Map(),
    peers = new Map(),
    candidates = new Map(),
    samples = new Set(),
    pool = catalogPool()
  // A single permit refills in 625 ms. A verified heartbeat refunds half a permit.
  const pending = new Set()
  const PRESENCES = 48
  const ANSWERS = 16
  const MAX_PENDING = ANSWERS / 2
  const interval = 5000 / ANSWERS
  let lastDial = -Infinity
  function settle(key, ok) {
    if (!secret) return
    if (pending.delete(key)) {
      nextDial = lastDial + (ok ? interval : 2 * interval)
      clearTimeout(dialTimer)
      dialTimer = null
    } else if (ok) return
    queueMicrotask(fill)
  }
  let nextDial = 0,
    dialTimer,
    nextSample = 0,
    sampleTimer,
    more = false,
    expanding = false
  let secret,
    recipient,
    timer,
    enabled = false
  let paused = false
  let budget = 0,
    answerBudget = 0,
    hintBudget = 0,
    windowStart = -Infinity
  function refill() {
    if (Date.now() - windowStart >= 5000) {
      budget = PRESENCES
      answerBudget = ANSWERS
      hintBudget = 16
      windowStart = Date.now()
    }
  }
  function allowPresence(event) {
    if (!fresh(event) || budget <= 0) return false
    // Repeated announcements in relay order must leave room for unseen keys.
    const entry = candidates.get(event.pubkey)
    if (entry && !entry.used && entry.expires > Date.now() && budget <= PRESENCES / 2) return false
    budget--
    return true
  }
  function receive({ data }) {
    refill()
    if (!secret || !/^\[\s*"EVENT"/.test(data)) return
    const e = signalEvent(data, recipient, (event) =>
      event.kind === 20746
        ? peers.get(event.pubkey)?.awaiting() && answerBudget-- > 0
        : allowPresence(event),
    )
    if (!e) return
    if (e.kind === 20744) return remember(e)
    try {
      peers.get(e.pubkey)?.answer(e)
    } catch {
      /* Ignore invalid ciphertext. */
    }
  }
  function queueSample(sample) {
    if (sample) samples.add(sample)
    if (sampleTimer) return
    for (const request of samples) {
      const wait = nextSample - Date.now()
      if (wait > 0) {
        sampleTimer = setTimeout(() => {
          sampleTimer = null
          queueSample()
        }, wait)
        return
      }
      samples.delete(request)
      // Each reply may need four verifications out of the sixteen per five seconds.
      if (request(expanding)) nextSample = Date.now() + 5000 / 4
    }
  }
  function refreshHints() {
    if (!expanding) return
    for (const peer of peers.values()) queueSample(peer.sample)
  }
  function hints(events) {
    if (!Array.isArray(events) || events.length > 4) return
    refill()
    for (const event of events) {
      if (hintBudget <= 0) return
      if (event?.kind !== 20744 || !fresh(event)) continue
      hintBudget--
      const e = signalEvent(JSON.stringify(['EVENT', topic, event]), recipient)
      if (e) remember(e)
    }
  }
  function waiting() {
    const now = Date.now()
    const keys = []
    // Keep expired future-dated timestamps as replay guards until the signature ages out.
    for (const [key, entry] of candidates) {
      if (Math.abs(now / 1000 - entry.at) > 30) candidates.delete(key)
      else if (!entry.used && now <= entry.expires && !peers.has(key)) keys.push(key)
    }
    return keys
  }
  function notify(value) {
    if (value === more) return
    more = value
    candidatesChanged()
  }
  function fresh({ pubkey, created_at }) {
    return pubkey !== recipient && !peers.has(pubkey) && !(candidates.get(pubkey)?.at >= created_at)
  }
  function remember({ pubkey: key, created_at: at }) {
    // Renew a waiting lease in place. A failed attempt rejoins at the back.
    if (candidates.get(key)?.used) candidates.delete(key)
    candidates.set(key, { at, expires: Date.now() + 30000 })
    fill()
  }
  function fill() {
    if (!secret || dialTimer) return
    const keys = waiting()
    // A small group fits in one wave. Grow logarithmically, counting negotiations as work.
    const idle = Math.max(
      MAX_PENDING,
      2 * Math.ceil(Math.log2(1 + peers.size + keys.length)) - pending.size,
    )
    if (!keys.length || pending.size >= MAX_PENDING || (!expanding && peers.size >= idle))
      return notify(!!keys.length)
    refill()
    const reserveUntil = pending.size >= answerBudget ? windowStart + 5000 : 0
    const wait = Math.max(nextDial, reserveUntil) - Date.now()
    if (wait > 0) {
      dialTimer = setTimeout(() => {
        dialTimer = null
        fill()
      }, wait)
      return notify(true)
    }
    const key = keys[0]
    pending.add(key)
    lastDial = Date.now()
    nextDial = lastDial + 2 * interval
    candidates.get(key).used = true
    dial(key)
    notify(keys.length > 1)
    if (keys.length > 1) queueMicrotask(fill)
  }
  function dial(key) {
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
          settle(key, true)
          onSource(id, source)
        },
        () => {
          settle(key, false)
          samples.delete(peer.sample)
          peers.delete(key)
          onSource(id, null)
          progress(id, null)
        },
        shouldSync,
        (next, pages) => progress(id, next, pages),
        hints,
        pool,
        queueSample,
        turnServers,
      )
      peers.set(key, peer)
    } catch {
      pending.delete(key)
      /* A failed RTC setup leaves the slot available. */
    }
  }
  function maintain() {
    if (!enabled || paused || !navigator.onLine) return
    fill()
    refreshHints()
    if (!secret) {
      secret = generateSecretKey()
      recipient = getPublicKey(secret)
    }
    const relay = getRelay()
    if (relay === null) return
    for (const url of relay ? relay.split(',') : urls) {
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
    clearTimeout(sampleTimer)
    sampleTimer = null
    samples.clear()
    clearTimeout(dialTimer)
    dialTimer = null
    candidates.clear()
    pending.clear()
    for (const { socket } of sockets.values()) socket.close()
    sockets.clear()
    for (const peer of peers.values()) peer.close()
    notify(false)
  }
  return {
    hasMore() {
      more = waiting().length > 0
      return more
    },
    query(text) {
      expanding = enabled && !!text
      if (expanding) fill()
      refreshHints()
    },
    configure(value) {
      enabled = value
      if (!enabled) expanding = false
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
