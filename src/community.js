import {
  createRelayManager,
  createTopicStrategy,
  genId,
  getRelays,
  makeSocket,
} from '@trystero-p2p/core'
import { defaultRelayUrls } from 'trystero'
import { finalizeEvent, generateSecretKey, verifyEvent } from 'nostr-tools/pure'
import { demandGap, demandStart, neighborIds } from './neighbors.js'

// The Nostr room and directed topics must use the same kinds as Trystero 0.27.
function kind(topic) {
  let hash = 2166136261
  for (let i = 0; i < topic.length; i++) hash = Math.imul(hash ^ topic.charCodeAt(i), 16777619)
  return 20000 + ((hash >>> 0) % 10000)
}

const now = () => Math.floor(Date.now() / 1000)
const validId = (id) => typeof id === 'string' && /^[0-9A-Za-z]{20}$/.test(id)

// Only root announcements wait for a dial slot. Trystero handles directed
// pings, glare, offers, answers and trickle ICE immediately, including legacy peers.
function join(config, id, changed) {
  const key = generateSecretKey()
  const live = new Set()
  const roster = new Map()
  const pending = new Map()
  const seen = new Map()
  // Trystero expires unanswered offers at 57.333 s and inbound setups at 23.333 s.
  const offerLease = 58000
  const answerLease = 24000
  let self,
    timer,
    nextDial = 0,
    lastDial,
    expanded = false,
    stopped = false
  let second, roots, signals

  function wake() {
    if (!timer && !stopped)
      timer = setTimeout(pump, Math.max(expanded ? 0 : 450, nextDial - Date.now()))
  }

  function reschedule(deadline) {
    clearTimeout(timer)
    timer = null
    nextDial = deadline
    wake()
  }

  function pump() {
    timer = null
    const time = Date.now()
    if (!self || !roster.size) return
    const ring = expanded ? null : neighborIds(self, [...live, ...roster.keys()], live.size)
    let next
    for (const [peer, entry] of roster) {
      const requested = entry.signal && !entry.signal.aborted
      if (live.has(peer) || pending.has(peer) || (ring && !ring.has(peer) && !requested)) continue
      if (![...entry.routes].some(([c, expiry]) => expiry > now() && c.socket?.readyState === 1))
        continue
      if (requested) {
        next = entry
        break
      }
      if (!next || entry.attempt < next.attempt) next = entry
    }
    if (!next) return
    next.signal = null
    next.attempt = time
    pending.set(next.peerId, time + offerLease)
    // The core shares one offer across the relays that actually saw this peer.
    for (const [client, expiry] of next.routes)
      if (expiry > now() && client.socket?.readyState === 1)
        client.forward(client.root, { peerId: next.peerId })
    lastDial = { peerId: next.peerId, attempt: time }
    nextDial = time + demandGap(pending.size, false)
    wake()
  }

  function send(client, topic, content) {
    if (stopped || !client.sub || client.socket?.readyState !== 1) return
    const event = finalizeEvent(
      { kind: kind(topic), tags: [['x', topic]], created_at: now(), content },
      key,
    )
    client.send(JSON.stringify(['EVENT', event]))
  }

  function announce(client, hello) {
    clearTimeout(client.reply)
    client.reply = null
    client.published = Date.now()
    send(client, client.root, JSON.stringify({ peerId: self, nonce: genId(8), hello }))
  }

  function subscribe(client) {
    clearTimeout(client.retry)
    if (stopped || !client.root) return
    const topics = [client.root, client.direct]
    client.sub = genId(32)
    client.send(
      JSON.stringify([
        'REQ',
        client.sub,
        { kinds: topics.map(kind), '#x': topics, since: now() - 60 },
      ]),
    )
  }

  function receive(client, data) {
    if (stopped || !client.sub || data.length > 132096) return
    const message = JSON.parse(data)
    if (!Array.isArray(message) || message[1] !== client.sub) return
    const [type, , event] = message
    if (type === 'CLOSED') {
      client.sub = null
      client.retry = setTimeout(
        () => {
          subscribe(client)
          announce(client, true)
        },
        5000 + Math.random() * 5000,
      )
      return
    }
    if (type !== 'EVENT' || !Array.isArray(event?.tags) || event.tags.length !== 1) return
    const tag = event.tags[0]
    if (!Array.isArray(tag) || tag.length !== 2 || tag[0] !== 'x') return
    const topic = tag[1]
    const root = topic === client.root
    const time = now()
    if (
      (!root && topic !== client.direct) ||
      event.kind !== kind(topic) ||
      typeof event.content !== 'string' ||
      event.content.length > (root ? 256 : 131072) ||
      !Number.isSafeInteger(event.created_at) ||
      event.created_at < time - 60 ||
      event.created_at > time + 30 ||
      typeof event.id !== 'string' ||
      event.id.length !== 64 ||
      typeof event.sig !== 'string' ||
      event.sig.length !== 128 ||
      seen.has(event.id)
    )
      return

    // Bound signature work and replay memory across all relays. A burst of
    // discovery traffic must not consume the directed signaling budget.
    if (second !== time) {
      second = time
      roots = 64
      signals = 128
    }
    if ((root ? roots-- : signals--) <= 0 || !verifyEvent(event)) return
    seen.set(event.id, event.created_at + 61)
    const msg = JSON.parse(event.content)
    if (!validId(msg?.peerId) || msg.peerId === self) return
    const peer = msg.peerId
    if (!root) {
      if (
        typeof msg.offer === 'string' &&
        msg.offerId &&
        roster.has(peer) &&
        !live.has(peer) &&
        !pending.has(peer)
      )
        pending.set(peer, Date.now() + answerLease)
      client.forward(topic, event.content)
      return
    }
    if (
      Object.keys(msg).some((k) => !['peerId', 'nonce', 'hello'].includes(k)) ||
      (msg.hello !== undefined && typeof msg.hello !== 'boolean') ||
      (msg.nonce !== undefined && typeof msg.nonce !== 'string')
    )
      return
    // Ephemeral events have no history. Coalesce a burst of arrivals into
    // one jittered presence per relay. Replies never solicit another reply.
    let entry = roster.get(peer)
    // Stock clients omit hello. Answer their first presence too, so a late
    // legacy reader need not wait for the next 60-second heartbeat.
    if ((msg.hello === true || (msg.hello === undefined && !entry)) && !client.reply) {
      const wait = Math.max(0, client.published + 5000 - Date.now())
      client.reply = setTimeout(() => announce(client, false), wait + 100 + Math.random() * 300)
    }
    if (!entry) {
      entry = { peerId: peer, routes: new Map(), attempt: 0 }
      roster.set(peer, entry)
      changed()
    }
    entry.routes.set(client, Math.max(entry.routes.get(client) ?? 0, event.created_at + 90))
    if (!live.has(peer) && !pending.has(peer)) wake()
  }

  const manager = createRelayManager(
    (c) => c.socket,
    (c) => {
      clearTimeout(c.reply)
      clearTimeout(c.retry)
      c.close()
    },
  )
  const strategy = createTopicStrategy({
    init: (options) =>
      getRelays(options, defaultRelayUrls, 5, true).map((url) => {
        const client = manager.register(url, () => {
          const c = makeSocket(
            url,
            (data) => receive(c, data),
            () => {
              if (!c.root || stopped) return
              subscribe(c)
              announce(c, true)
            },
          )
          return c
        })
        return manager.lease(client, client.ready)
      }),
    subscribeTopic(client, topic, forward, context) {
      self = context.peerId
      if (context.kind === 'self') client.direct = topic
      else {
        client.root = topic
        client.forward = forward
        subscribe(client)
      }
      return () => {
        if (client.sub) client.send(JSON.stringify(['CLOSE', client.sub]))
        client.sub = null
      }
    },
    publishTopic(client, topic, msg, context) {
      if (context.kind === 'announce') announce(client, !client.published)
      else send(client, topic, typeof msg === 'string' ? msg : JSON.stringify(msg))
    },
  })
  const relay = config.relayConfig
  const relayConfig =
    relay && 'url' in relay && !relay.urls ? { ...relay, urls: [relay.url] } : relay
  const room = strategy({ ...config, relayConfig, identity: 'none' }, id)
  // Collect the initial presence burst before choosing neighbors.
  const joinedAt = Date.now()
  nextDial = joinedAt + 850
  room.onPeerJoin(({ peerId }) => {
    if (stopped) return
    live.add(peerId)
    const initiated =
      lastDial?.peerId === peerId && pending.get(peerId) === lastDial.attempt + offerLease
    pending.delete(peerId)
    if (expanded && initiated && !pending.size) reschedule(lastDial.attempt + demandGap(0, true))
    changed()
  })
  room.onPeerLeave(({ peerId }) => {
    if (stopped) return
    live.delete(peerId)
    roster.delete(peerId)
    wake()
    changed()
  })
  const reap = setInterval(() => {
    const time = now()
    let dirty = false
    for (const [id, expiry] of seen) if (expiry <= time) seen.delete(id)
    for (const [peer, until] of pending)
      if (until <= Date.now()) {
        pending.delete(peer)
        wake()
      }
    for (const [peer, entry] of roster) {
      for (const [client, expiry] of entry.routes) if (expiry <= time) entry.routes.delete(client)
      if (!entry.routes.size) {
        roster.delete(peer)
        dirty = true
      }
    }
    if (dirty) {
      wake()
      changed()
    }
  }, 1000)
  const leave = room.leave
  room.leave = () => {
    stopped = true
    key.fill(0)
    clearTimeout(timer)
    clearInterval(reap)
    roster.clear()
    pending.clear()
    live.clear()
    seen.clear()
    return leave()
  }
  return {
    room,
    sockets: manager.getSockets,
    self: () => self,
    prefer(peerId, signal) {
      // A referral only changes priority inside the existing presence roster.
      const entry = roster.get(peerId)
      if (stopped || !entry || signal.aborted) return false
      if (!pending.has(peerId) && !live.has(peerId)) {
        entry.signal = signal
        wake()
      }
      return true
    },
    expand(value) {
      if (expanded === value) return
      expanded = value
      if (!lastDial) reschedule(joinedAt + (expanded ? demandStart : 850))
      else if (!expanded) reschedule(nextDial)
      else wake()
    },
    hasMore() {
      for (const peer of roster.keys()) if (!live.has(peer)) return true
      return false
    },
  }
}

export function createCommunity(candidatesChanged = () => {}) {
  let current
  return {
    joinRoom(config, id) {
      current = join(config, id, candidatesChanged)
      return current.room
    },
    getRelaySockets: () => current?.sockets() ?? {},
    self: () => current?.self(),
    prefer: (peerId, signal) => current?.prefer(peerId, signal),
    expand: (value) => current?.expand(value),
    hasMore: () => current?.hasMore() ?? false,
  }
}
