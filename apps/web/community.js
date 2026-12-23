import { hashTopic, createTopicStrategy, genId, getRelays, makeSocket } from '@trystero-p2p/core'
import { defaultRelayUrls } from 'trystero'
import { finalizeEvent, generateSecretKey, verifyEvent } from 'nostr-tools/pure'
import { stopKind, stopTags } from './listing-stops.js'
import { relayWindow, relayBudget, retryRoute } from './relay-rotation.js'
import { demandGap, demandStart, firstCatalogWait, neighborIds, shouldReply } from './neighbors.js'

// The Nostr room and directed topics must use the same kinds as Trystero 0.27.
function kind(topic) {
  let hash = 2166136261
  for (let i = 0; i < topic.length; i++) hash = Math.imul(hash ^ topic.charCodeAt(i), 16777619)
  return 20000 + ((hash >>> 0) % 10000)
}

const now = () => Math.floor(Date.now() / 1000)
const validId = (id) => typeof id === 'string' && /^[0-9A-Za-z]{20}$/.test(id)

const fresh = (e) => e.created_at >= now() - 5 && e.created_at <= now() + 2
const hex = (s, n = 64) => typeof s === 'string' && s.length === n && /^[0-9a-f]+$/.test(s)
const signedShape = (e) => hex(e.id) && hex(e.pubkey) && hex(e.sig, 128)
function notice(e) {
  if (
    !e ||
    typeof e !== 'object' ||
    Object.keys(e).length !== 7 ||
    e.kind !== stopKind ||
    e.content !== '' ||
    !signedShape(e) ||
    !Number.isSafeInteger(e.created_at) ||
    e.created_at <= now() - 60 ||
    e.created_at > now() + 5 ||
    !Array.isArray(e.tags) ||
    e.tags.length !== 3 ||
    !hex(e.tags[0]?.[1])
  )
    return false
  return stopTags(e.tags[0][1], e.created_at).every(([k, v], i) => {
    const tag = e.tags[i]
    return Array.isArray(tag) && tag.length === 2 && tag[0] === k && tag[1] === v
  })
}

// Only root announcements wait for a dial slot. Trystero handles directed
// pings, glare, offers, answers and trickle ICE immediately, including legacy peers.
function join(config, id, changed) {
  const key = generateSecretKey()
  const live = new Set()
  const introduced = new Set()
  // A wave of later joins can displace every early responder from the ring.
  // Keep at most two startup paths eligible until the first listing arrives.
  let early = new Set()
  const roster = new Map()
  const pending = new Map()
  const seen = new Map()
  // Trystero expires unanswered offers at 57.333 s and inbound setups at 23.333 s.
  const offerLease = 58000
  const answerLease = 24000
  const firstRetry = 15000
  let self,
    timer,
    nextDial = 0,
    lastDial,
    firstInboundUntil = 0,
    idleAfter = 0,
    answeredBy,
    searchingSince,
    retrySearchAt,
    searchDelay,
    expanded = false,
    stopped = false
  const listeners = new Set()
  const allow = relayBudget()
  let clients = []
  const online = (c) => c.sub && c.pipe?.socket?.readyState === 1

  let alarm = Infinity
  function wake() {
    const due = Math.max(Date.now() + (expanded ? 0 : 450), nextDial)
    if (stopped || (timer && alarm <= due)) return
    clearTimeout(timer)
    alarm = due
    timer = setTimeout(pump, due - Date.now())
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
    const startup = ring && time < joinedAt + 8000 && early
    let next,
      deferred = Infinity
    let firstResponder
    for (const [peer, entry] of roster) {
      const requested = entry.signal && !entry.signal.aborted
      if (live.has(peer) || pending.has(peer)) continue
      if (
        ring &&
        !ring.has(peer) &&
        !requested &&
        (live.size || !entry.returned) &&
        !(startup && startup.has(peer) && !entry.attempt)
      )
        continue
      if (![...entry.routes].some(([c, expiry]) => expiry > now() && online(c))) continue
      // Legacy neighbors can initiate at 450 ms without announcing first.
      // Give a lone responder a short grace period. Referrals bypass it.
      const lone = !lastDial && !live.size && roster.size === 1 && entry.returned
      const until = Math.max(
        entry.defer ?? 0,
        !expanded && live.size ? idleAfter : 0,
        lone ? joinedAt + 550 : 0,
        !lastDial && !live.size ? firstInboundUntil : 0,
      )
      if (!requested && until > time) {
        deferred = Math.min(deferred, until)
        continue
      }
      if (requested) {
        next = entry
        firstResponder = null
        break
      }
      if (startup && !entry.attempt && startup.has(peer)) firstResponder ??= entry
      if (
        !next ||
        entry.attempt < next.attempt ||
        (entry.attempt === next.attempt && entry.returned && !next.returned)
      )
        next = entry
    }
    next = firstResponder ?? next
    if (!next) {
      if (Number.isFinite(deferred)) {
        alarm = deferred
        timer = setTimeout(pump, deferred - time)
      }
      return
    }
    next.signal = null
    next.attempt = time
    pending.set(next.peerId, time + offerLease)
    // The core shares one offer across the relays that actually saw this peer.
    for (const [client, expiry] of next.routes)
      if (expiry > now() && online(client)) client.forward(client.root, { peerId: next.peerId })
    lastDial = { peerId: next.peerId, attempt: time }
    nextDial =
      time +
      Math.max(
        (next.returned || next.beacon) && !live.size ? 750 : 0,
        demandGap(pending.size, false),
      )
    wake()
  }

  function transmit(client, frame) {
    const socket = client.pipe?.socket
    if (stopped || socket?.readyState !== 1 || socket.bufferedAmount > 512 * 1024) return false
    try {
      client.pipe.send(JSON.stringify(frame))
      return true
    } catch {
      return false
    }
  }

  function send(client, topic, content) {
    if (stopped || !client.sub || client.pipe?.socket?.readyState !== 1) return
    const event = finalizeEvent(
      { kind: kind(topic), tags: [['x', topic]], created_at: now(), content },
      key,
    )
    if (transmit(client, ['EVENT', event])) return event
  }

  function announce(client, hello) {
    clearTimeout(client.reply)
    client.reply = null
    client.published = Date.now()
    // Keep the old three-field envelope. A challenge is the signed event
    // itself. Its id binds the reply to the nonce, topic and room signer.
    const nonce = hello ? 'or1:' + genId(24) : genId(8)
    const event = send(client, client.root, JSON.stringify({ peerId: self, nonce, hello }))
    if (hello && event) client.challenges.set(event.id, event)
  }

  function answer(client, event, peer) {
    if (client.answer || live.has(peer)) return
    const upstream = live.has(answeredBy) && roster.get(answeredBy)
    const following = upstream?.returned && upstream.routes.get(client) > now()
    const repeated = roster.get(peer)?.routes.get(client) > now()
    if (!shouldReply(following, repeated, roster.size, live.size - introduced.size)) return
    const sub = client.sub
    const wait = Math.max(0, (client.answered ?? 0) + 1000 - Date.now())
    client.answer = setTimeout(
      async () => {
        try {
          const topic = await hashTopic(
            JSON.stringify([JSON.stringify(['Trystero', config.appId, id]), peer]),
          )
          if (stopped || client.sub !== sub || live.has(peer) || !fresh(event)) return
          client.answered = Date.now()
          const entry = roster.get(peer)
          if (entry && send(client, topic, JSON.stringify({ peerId: self, response: event.id })))
            entry.answered = true
        } catch {
          // A failed topic hash cannot establish a return path.
        } finally {
          if (client.sub === sub) client.answer = null
        }
      },
      wait + (following ? 320 : 80) + Math.random() * 220,
    )
  }

  function subscribeStops(client) {
    if (stopped || !listeners.size || client.stops || !online(client)) return
    client.stops = genId(32)
    const sent = transmit(client, [
      'REQ',
      client.stops,
      {
        kinds: [stopKind],
        '#t': ['openread-stop-v1'],
        since: now() - 60,
        limit: 256,
      },
    ])
    if (!sent) retry(client, true)
  }

  function unwatch(client) {
    clearTimeout(client.stopRetry)
    if (client.stops) transmit(client, ['CLOSE', client.stops])
    client.stops = null
  }

  function watchStops(callback) {
    if (stopped) return () => {}
    listeners.add(callback)
    for (const c of clients) subscribeStops(c)
    return () => {
      if (listeners.delete(callback) && !listeners.size) for (const c of clients) unwatch(c)
    }
  }

  function publishStop(event) {
    if (stopped || !notice(event) || !allow(null, 'publish')) return false
    let sent = false
    for (const c of clients) if (c.sub && transmit(c, ['EVENT', event])) sent = true
    return sent
  }

  function resetSignal(client) {
    clearTimeout(client.retry)
    clearTimeout(client.probe)
    clearTimeout(client.reply)
    clearTimeout(client.answer)
    client.reply = client.answer = client.sub = null
    client.challenges.clear()
    client.heard = false
  }

  function subscribe(client) {
    if (stopped || !client.root || client.pipe?.socket?.readyState !== 1) return
    resetSignal(client)
    const topics = [client.root, client.direct]
    client.sub = genId(32)
    const sent = transmit(client, [
      'REQ',
      client.sub,
      { kinds: topics.map(kind), '#x': topics, since: now() - 60 },
    ])
    if (!sent) return retry(client, false)
    subscribeStops(client)
    announce(client, true)
    if (roster.size) wake()
    // Repeat once on a silent cold start or search. In a quiet room the
    // next slot already gives another chance, without a second broadcast.
    if (!expanded && Date.now() - joinedAt >= 5000) return
    // Both ids remain valid so a slow, still-fresh first reply can arrive.
    client.probe = setTimeout(
      () => {
        if (online(client) && !live.size && (expanded || !roster.size)) announce(client, true)
      },
      450 + Math.random() * 250,
    )
  }

  function retry(client, stops) {
    const delay = stops ? 'stopDelay' : 'delay'
    const wait = client[delay] ?? 1000
    client[delay] = Math.min(wait * 2, 30000)
    if (stops) client.stops = null
    else resetSignal(client)
    client[stops ? 'stopRetry' : 'retry'] = setTimeout(
      () => (stops ? subscribeStops(client) : subscribe(client)),
      wait + Math.random() * wait,
    )
  }

  function receive(client, data) {
    if (stopped || !data || data.length > 132096 || !allow(client, 'frames', null, data.length))
      return
    const message = JSON.parse(data)
    if (!Array.isArray(message)) return
    const [type, sub, event] = message
    if (!sub) return
    if (sub === client.stops) {
      if (type === 'CLOSED') return retry(client, true)
      if (
        type !== 'EVENT' ||
        data.length > 1024 ||
        !notice(event) ||
        !allow(client, 'stop', event.pubkey)
      )
        return
      // Only the listing owner knows which signed notices apply.
      for (const listener of listeners) listener(event)
      return
    }
    if (sub !== client.sub) return
    if (type === 'CLOSED') return retry(client, false)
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
      !signedShape(event) ||
      seen.has(event.id) ||
      !allow(client, root ? 'root' : 'signal', event.pubkey) ||
      !verifyEvent(event)
    )
      return
    const msg = JSON.parse(event.content)
    if (!validId(msg?.peerId) || msg.peerId === self) return
    const peer = msg.peerId
    if (!root && !('response' in msg)) {
      if (
        Object.keys(msg).some(
          (k) => !['peerId', 'offerId', 'offer', 'answer', 'candidate'].includes(k),
        )
      )
        return
      seen.set(event.id, event.created_at + 61)
      if (
        typeof msg.offer === 'string' &&
        msg.offerId &&
        roster.has(peer) &&
        !live.has(peer) &&
        !pending.has(peer)
      )
        pending.set(peer, Date.now() + answerLease)
      // Bare directed pings can precede both presence and offer. Process
      // them immediately but let just one inbound setup get a head start.
      if (
        !firstInboundUntil &&
        !lastDial &&
        !live.size &&
        (typeof msg.offer === 'string' || Object.keys(msg).length === 1)
      )
        firstInboundUntil = Date.now() + firstCatalogWait
      client.busy = Date.now() + answerLease
      client.forward(topic, event.content)
      return
    }
    let entry = roster.get(peer)
    if (!root) {
      const challenge = client.challenges.get(msg.response)
      if (
        Object.keys(msg).length !== 2 ||
        !challenge ||
        !fresh(event) ||
        !fresh(challenge) ||
        challenge.pubkey === event.pubkey ||
        (entry && entry.key !== event.pubkey)
      )
        return
      // Proof of a return path is only a candidate, never proof of a file.
    } else {
      if (
        Object.keys(msg).some((k) => !['peerId', 'nonce', 'hello'].includes(k)) ||
        (msg.hello !== undefined && typeof msg.hello !== 'boolean') ||
        (msg.nonce !== undefined && typeof msg.nonce !== 'string')
      )
        return
      const modern = msg.nonce?.startsWith('or1:')
      let broadcast = msg.hello === true || (msg.hello === undefined && !entry)
      if (modern) {
        if (!msg.hello || !/^or1:[A-Za-z0-9]{24}$/.test(msg.nonce) || !fresh(event)) return
        // A burst shares one ordinary presence update. Keep the signed
        // response lane at one per second, including simultaneous arrivals.
        broadcast = !entry && live.size > 0 && !!client.answer
        answer(client, event, peer)
      }
      if (broadcast && !client.reply) {
        const wait = Math.max(0, client.published + 5000 - Date.now())
        client.reply = setTimeout(() => announce(client, false), wait + 100 + Math.random() * 300)
      }
    }
    seen.set(event.id, event.created_at + 61)
    // Other newcomers can arrive together before any established peer replies.
    if ((!root || !msg.hello) && !client.heard) {
      client.heard = true
      clearTimeout(client.probe)
      // A response proves a return path only. Save the one retry for a
      // still-unsatisfied search after the first catalog has had time to arrive.
      if (client.challenges.size === 1) {
        client.probe = setTimeout(
          () => {
            if (expanded && online(client)) announce(client, true)
          },
          Math.max(0, client.published + 1150 - Date.now()),
        )
      }
    }
    client.delay = 1000
    // A coalesced beacon can trail the first hello by five seconds.
    // Peers we saw joining alongside us already compete on the normal ring.
    if (!entry && early?.size < 2 && Date.now() < joinedAt + 6000 && (!root || msg.hello === false))
      early.add(peer)
    if (!entry) {
      entry = { peerId: peer, key: event.pubkey, routes: new Map(), attempt: 0 }
      roster.set(peer, entry)
      changed()
    }
    if (!root) {
      // Keep a recently proven path available across a rotation. Its lease
      // cannot add an endpoint to the approved group or authorize content.
      client.busy = Date.now() + answerLease
      entry.returnPath = client
      entry.returned = true
      introduced.delete(peer)
      entry.defer = 0
    } else if (msg.nonce?.startsWith('or1:') && entry.defer === undefined) {
      entry.defer = Date.now() + 2400 + Math.random() * 1200
    } else if (msg.hello === true && entry.defer === undefined && live.size && !expanded) {
      // A legacy newcomer also dials. Give it one setup window to avoid
      // every established neighbor opening a connection at the same time.
      entry.defer = Date.now() + 1100
    } else if (msg.hello === false && entry.defer === undefined) {
      // A periodic broadcast may beat a fresh directed reply by a few ms.
      // Give the latter one extra slot, without postponing a legacy-only
      // room on subsequent broadcasts or delaying explicit referrals.
      entry.beacon = true
      entry.defer = joinedAt + 2 * demandStart
    }
    entry.routes.set(client, Math.max(entry.routes.get(client) ?? 0, event.created_at + 90))
    if (!live.has(peer) && !pending.has(peer)) {
      wake()
    }
  }

  function retire(client) {
    unwatch(client)
    resetSignal(client)
    client.pipe?.close()
    client.pipe = null
  }

  function rotate() {
    if (stopped || !clients.length) return
    const time = Date.now()
    const normal = relayWindow(clients, time, false)
    const failed = [...normal].some(
      (c) => c.pipe && (c.pipe.socket?.readyState > 1 || (!online(c) && time - c.started >= 2000)),
    )
    // Bound a silent cold start to one wider sweep, then resume normal rotation.
    const age = time - searchingSince
    const extra = expanded && !live.size && age < 5000 ? Math.floor(age / 1000) : 0
    const active = expanded || failed ? relayWindow(clients, time, true, extra) : normal
    for (const client of clients) {
      if (!client.root) continue
      if (!active.has(client)) {
        if (client.pipe && time >= client.hold && time >= client.busy) retire(client)
        continue
      }
      client.hold = time + 2500
      if (client.pipe) continue
      client.started = time
      // The core handles socket reconnects with jitter and exponential backoff.
      const ready = () => {
        if (stopped || client.pipe !== pipe) return
        clearTimeout(client.stopRetry)
        client.stops = null
        subscribe(client)
      }
      const pipe = makeSocket(
        client.url,
        (data) => {
          if (client.pipe === pipe && pipe.socket?.readyState === 1) receive(client, data)
        },
        ready,
      )
      client.pipe = pipe
      pipe.ready.then(ready, () => {})
    }
  }

  const strategy = createTopicStrategy({
    init(options) {
      clients = [...new Set(getRelays(options, defaultRelayUrls, 5, true))]
        .sort()
        .map((url) => ({ url, busy: 0, challenges: new Map() }))
      return clients
    },
    subscribeTopic(client, topic, forward, context) {
      self = context.peerId
      if (context.kind === 'self') client.direct = topic
      else {
        client.root = topic
        client.forward = forward
        rotate()
      }
      return () => retire(client)
    },
    publishTopic(client, topic, msg, context) {
      if (context.kind === 'announce') {
        if (client.sub && Date.now() - client.published >= 5000) announce(client, false)
      } else if (client.sub) {
        client.busy = Date.now() + answerLease
        send(client, topic, typeof msg === 'string' ? msg : JSON.stringify(msg))
      }
    },
  })
  const relay = config.relayConfig
  const relayConfig = relay && 'url' in relay ? { ...relay, urls: [relay.url] } : relay
  if (
    relayConfig &&
    'urls' in relayConfig &&
    (!Array.isArray(relayConfig.urls) ||
      !relayConfig.urls.length ||
      relayConfig.urls.some((url) => typeof url !== 'string' || !url))
  )
    throw Error('Invalid relay selection')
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
    const entry = roster.get(peerId)
    if (initiated && entry?.returned) {
      answeredBy = peerId
      // One retry preference after a signed reply AND an established channel.
      // Never persist a URL or change the agreed rotation.
      const path = entry.returnPath
      if (path && online(path) && entry.routes.get(path) > now())
        path.preferredUntil = Date.now() + 90000
    }
    // A later idle ring dial can complete after the introduction delay.
    // Only a reciprocal reply demonstrates that this neighbor answers too.
    if (entry?.answered && !entry.returned) introduced.add(peerId)
    if (expanded && live.size === 1 && !pending.size) {
      // Incoming and legacy connections also need one catalog interval.
      reschedule(Date.now() + firstCatalogWait)
    } else if (initiated && !pending.size) {
      // Allow the first catalog to arrive before widening a cold search.
      const settle = entry?.returned && live.size === 1 ? Date.now() + firstCatalogWait : 0
      reschedule(Math.max(settle, lastDial.attempt + demandGap(0, true)))
    }
    changed()
  })
  room.onPeerLeave(({ peerId }) => {
    if (stopped) return
    live.delete(peerId)
    introduced.delete(peerId)
    if (peerId === answeredBy) {
      answeredBy = undefined
      // There is no first catalog to wait for if its channel disappeared.
      if (!live.size && !pending.size && lastDial?.peerId === peerId)
        nextDial = lastDial.attempt + demandGap(0, true)
    }
    if (!live.size) idleAfter = 0
    roster.delete(peerId)
    wake()
    changed()
  })
  const reap = setInterval(() => {
    rotate()
    const time = now()
    let dirty = false
    for (const [id, expiry] of seen) if (expiry <= time) seen.delete(id)
    for (const c of clients)
      for (const [id, challenge] of c.challenges) if (!fresh(challenge)) c.challenges.delete(id)
    // A connected peer may lack the book. Give an unresolved search one
    // more hello after warmup. Only disconnected readers repeat it.
    if (expanded && (!live.size || searchDelay === firstRetry) && Date.now() >= retrySearchAt) {
      const route = retryRoute(
        clients.filter((c) => online(c) && !c.challenges.size),
        Date.now(),
      )
      if (route) {
        route.preferredUntil = 0
        announce(route, true)
        searchDelay = Math.min(60000, searchDelay * 2)
        retrySearchAt = Date.now() + searchDelay
      }
    }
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
    listeners.clear()
    for (const client of clients) retire(client)
    key.fill(0)
    clearTimeout(timer)
    clearInterval(reap)
    roster.clear()
    pending.clear()
    live.clear()
    introduced.clear()
    seen.clear()
    return leave()
  }
  return {
    room,
    sockets: () =>
      Object.fromEntries(clients.filter((c) => c.pipe?.socket).map((c) => [c.url, c.pipe.socket])),
    watchStops,
    publishStop,
    listed: () => {
      early = null
    },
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
      if (value) {
        searchingSince = Date.now()
        searchDelay = firstRetry
        retrySearchAt = searchingSince + searchDelay
      }
      // A completed search can yield to the selected transfer. Idle peers
      // joining a busy room must not postpone their first ring indefinitely.
      else if (live.size) idleAfter = Date.now() + 3000
      rotate()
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
    watchStops: (callback) => current?.watchStops(callback) ?? (() => {}),
    publishStop: (event) => current?.publishStop(event) ?? false,
    getRelaySockets: () => current?.sockets() ?? {},
    listed: () => current?.listed(),
    self: () => current?.self(),
    prefer: (peerId, signal) => current?.prefer(peerId, signal),
    expand: (value) => current?.expand(value),
    hasMore: () => current?.hasMore() ?? false,
  }
}
