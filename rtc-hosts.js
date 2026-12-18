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

export function signalEvent(raw, recipient) {
  if (typeof raw !== 'string' || raw.length > 32768) return
  try {
    const [action, sub, e] = JSON.parse(raw)
    if (
      action !== 'EVENT' ||
      sub !== topic ||
      !Number.isSafeInteger(e.created_at) ||
      Math.abs(Date.now() / 1000 - e.created_at) > 30 ||
      !goodHash(e.pubkey) ||
      !goodHash(e.id) ||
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
    if (tag && JSON.stringify(e.tags[0]) === JSON.stringify(tag) && verifyEvent(e)) return e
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
        limit: op === 'piece' ? CHUNK : op === 'ping' ? 64 : 96 * 1024,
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
      const books = query ? await lookup(query, signal) : new Map()
      if (!signal.aborted && !complete) update({ ...source, books })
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
      source.revision = revision
      complete = books
      if (!books) skipped = revision
      update({ ...source, books: books || new Map() })
    } catch {
      // Keep the last verified snapshot until the next heartbeat retries a changed catalog.
    } finally {
      progress(null)
    }
  }
}

function connect(event, secret, publish, update, remove, shouldSync, progress) {
  const key = event.pubkey
  const conversation = v2.utils.getConversationKey(secret, key)
  const pc = new RTCPeerConnection({ iceServers })
  const dc = pc.createDataChannel(topic)
  const { call, stop } = requests(dc, close)
  let heartbeat,
    offer,
    supportsCatalog = false,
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
    answer(e) {
      if (!offer || closed) return
      const data = JSON.parse(v2.decrypt(e.content, conversation))
      if (data.offer !== offer.id || typeof data.sdp !== 'string' || data.sdp.length > 12288) return
      supportsCatalog = data.catalog === true
      offer = null
      pc.setRemoteDescription({ type: 'answer', sdp: data.sdp }).catch(close)
    },
  }
}

// Independent of Trystero's private room framing. No address from an event is fetched.
export function rtcHosts(onSource, shouldSync, progress) {
  const sockets = new Map(),
    peers = new Map()
  let secret,
    recipient,
    timer,
    enabled = false
  let paused = false
  let budget = 0,
    windowStart = 0
  function receive({ data }) {
    if (Date.now() - windowStart > 5000) {
      budget = 64
      windowStart = Date.now()
    }
    if (!secret || budget <= 0 || !/^\[\s*"EVENT"/.test(data)) return
    budget--
    const e = signalEvent(data, recipient)
    if (!e) return
    const key = e.pubkey
    try {
      if (e.kind === 20746) return peers.get(key)?.answer(e)
      if (peers.has(key) || peers.size >= 4) return
      const id = 'rtc:' + key
      const peer = connect(
        e,
        secret,
        (event) => {
          for (const { socket } of sockets.values())
            if (socket.readyState === 1) socket.send(JSON.stringify(['EVENT', event]))
        },
        (source) => onSource(id, source),
        () => {
          peers.delete(key)
          onSource(id, null)
          progress(id, null)
        },
        shouldSync,
        (next, pages) => progress(id, next, pages),
      )
      peers.set(key, peer)
    } catch {
      /* Invalid keys or ciphertext cannot establish an RTC session. */
    }
  }
  function maintain() {
    if (!enabled || paused || !navigator.onLine) return
    if (!secret) {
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
    secret = null
    for (const { socket } of sockets.values()) socket.close()
    sockets.clear()
    for (const peer of peers.values()) peer.close()
  }
  return {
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
