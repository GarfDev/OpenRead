// Two entrances to the same temporary Nostr bus. A third bus has no peers.
// Keep failed ports reserved until the browsers exit.
import assert from 'node:assert/strict'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { verifyEvent } from 'nostr-tools/pure'
import { WebSocketServer } from 'ws'

export async function rendezvous(markers, errors) {
  const clients = new Set()
  let partitioned = true
  const listeners = []
  const traffic = new Map()
  const counters = { frames: 0, events: 0, receipts: 0, rejected: 0 }
  const forbidden = markers.map((s) => s.toLowerCase())
  function inspect(text) {
    counters.frames++
    const lower = text.toLowerCase()
    if (forbidden.some((s) => lower.includes(s))) errors.push('private marker in signaling')
  }
  function send(ws, frame) {
    if (ws.readyState !== 1) return
    const text = JSON.stringify(frame)
    inspect(text)
    ws.send(text)
  }
  function receive(ws, raw) {
    const text = raw.toString()
    inspect(text)
    const [type, arg, ...filters] = JSON.parse(text)
    if (type === 'CLOSE') return ws.subs.delete(arg)
    if (type === 'REQ') {
      ws.subs.set(arg, filters)
      return send(ws, ['EOSE', arg])
    }
    assert(type === 'EVENT' && verifyEvent(arg), 'invalid Nostr publication')
    counters.events++
    send(ws, ['OK', arg.id, true, ''])
    counters.receipts++
    for (const peer of clients) {
      if ((partitioned && ws.isolated !== peer.isolated) || ws.member === peer.member) continue
      for (const [id, rules] of peer.subs) {
        if (
          rules.some(
            (rule) =>
              rule.kinds?.includes(arg.kind) &&
              arg.tags.some(([k, v]) => (k === 'x' || k === 't') && rule['#' + k]?.includes(v)),
          )
        ) {
          send(peer, ['EVENT', id, arg])
        }
      }
    }
  }
  async function listen(isolated) {
    let up = true
    const s = new WebSocketServer({
      host: '127.0.0.1',
      port: 0,
      perMessageDeflate: false,
      verifyClient: ({ req }) => {
        const ok =
          up &&
          req.socket.remoteAddress === '127.0.0.1' &&
          /^\/\d+$/.test(req.url) &&
          !req.headers.cookie
        if (!ok) counters.rejected++
        return ok
      },
    })
    listeners.push(s)
    await once(s, 'listening')
    s.on('connection', (ws, req) => {
      ws.member = Number(req.url.slice(1))
      ws.isolated = isolated
      ws.subs = new Map()
      clients.add(ws)
      if (!traffic.has(ws.member)) traffic.set(ws.member, [])
      traffic.get(ws.member).push(req.socket)
      ws.on('close', () => clients.delete(ws))
      ws.on('error', (e) => errors.push(e.message))
      ws.on('message', (data) => {
        try {
          receive(ws, data)
        } catch (e) {
          errors.push(e.message)
        }
      })
    })
    return {
      url: (id) => 'ws://127.0.0.1:' + s.address().port + '/' + id,
      drop() {
        up = false
        assert(s.clients.size, 'expected live sockets at outage')
        for (const ws of s.clients) ws.terminate()
      },
    }
  }
  return {
    a: await listen(false),
    b: await listen(false),
    island: await listen(true),
    heal() {
      partitioned = false
    },
    counters,
    bytes(id) {
      const sockets = id === undefined ? [...traffic.values()].flat() : traffic.get(id) || []
      return sockets.reduce((n, s) => n + s.bytesRead + s.bytesWritten, 0)
    },
    close() {
      for (const s of listeners) {
        for (const ws of s.clients) ws.terminate()
        s.close()
      }
    },
  }
}

// One UDP meter per ICE offer. The fixture learns both ports from native
// local candidates, never from a remote SDP, a relay or application data.
export function datagrams(errors) {
  const pipes = new Map()
  const loop = '127.0.0.1'
  let dropped = 0
  return {
    async register(i, offer, port) {
      assert(/^\d{1,24}:[A-Za-z0-9+/]{4,256}$/.test(offer))
      assert(Number.isInteger(port) && port > 1024 && port <= 65535)
      if (!pipes.has(offer)) {
        const socket = createSocket('udp4')
        const ends = new Map()
        const pipe = { socket, ends, bytes: 0, bound: once(socket, 'listening') }
        pipes.set(offer, pipe)
        socket.on('error', (e) => errors.push(e.message))
        socket.on('message', (data, from) => {
          pipe.bytes += data.length + 28
          if (from.address !== loop || !ends.has(from.port) || ends.size !== 2) {
            dropped++
            return
          }
          const dest = [...ends.keys()].find((port) => port !== from.port)
          socket.send(data, dest, loop)
        })
        socket.bind(0, loop)
      }
      const pipe = pipes.get(offer)
      if (!pipe.ends.has(port)) {
        assert(pipe.ends.size < 2 && ![...pipe.ends.values()].includes(i), 'ambiguous ICE meter')
        pipe.ends.set(port, i)
      }
      assert.equal(pipe.ends.get(port), i)
      await pipe.bound
      return pipe.socket.address().port
    },
    bytes(i) {
      let sum = 0
      for (const p of pipes.values())
        if (i === undefined || [...p.ends.values()].includes(i)) sum += p.bytes
      return sum
    },
    get dropped() {
      return dropped
    },
    close() {
      for (const p of pipes.values()) p.socket.close()
    },
  }
}

// Relay only Chrome's actual loopback UDP candidate through the meter.
// Keep trickle, fingerprints, ICE credentials and the application unchanged.
export function instrument(allowed) {
  globalThis.WebSocket = class extends WebSocket {
    constructor(url, ...args) {
      const ok = new URL(url).href === allowed
      globalThis.dial(ok)
      if (!ok) throw Error('relay outside invitation')
      super(url, ...args)
    }
  }
  const pcs = []
  let sent = 0,
    received = 0
  const size = (data) =>
    typeof data === 'string'
      ? new TextEncoder().encode(data).length
      : (data.byteLength ?? data.size)
  // Count application frames separately. Neither payloads nor action
  // arguments enter the log. WS and UDP remain the billing boundary.
  const byAction = {}
  function account(data) {
    let name = 'other'
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      const bytes =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      if (bytes.length >= 2 && bytes[0] === 3) {
        if ((bytes[1] & 15) === 2) name = 'bulk'
        else if (bytes.length >= 36) {
          const tag = String.fromCharCode(...bytes.subarray(2, 34)).split('\0')[0]
          if (
            [
              'catalog',
              'routing',
              'textRouting',
              'piece',
              'manifest',
              'providerPut',
              'find',
              'textFind',
              '@_response',
            ].includes(tag)
          )
            name = tag
        }
      }
    }
    byAction[name] = (byAction[name] ?? 0) + size(data)
  }
  function observe(channel) {
    const send = channel.send.bind(channel)
    channel.send = (data) => {
      send(data)
      sent += size(data)
      account(data)
    }
    channel.addEventListener('message', (e) => {
      received += size(e.data)
      account(e.data)
    })
    return channel
  }
  globalThis.RTCPeerConnection = class extends globalThis.RTCPeerConnection {
    constructor(config) {
      super({ ...config, iceServers: [] })
      pcs.push(this)
      this.addEventListener(
        'icecandidate',
        async (e) => {
          const c = e.candidate
          if (!c || !e.isTrusted) return
          e.stopImmediatePropagation()
          if (c.protocol !== 'udp' || c.address !== '127.0.0.1' || c.type !== 'host') return
          const offer =
            this.localDescription?.type === 'offer' ? this.localDescription : this.remoteDescription
          const token = offer?.sdp.match(/^a=ice-ufrag:(\S+)/m)?.[1]
          // Chrome can use just four characters for the ICE fragment.
          // Distinguish concurrent offers by their SDP session as well.
          const sid = offer?.sdp.match(/^o=- (\d+) /m)?.[1]
          if (!token || !sid) throw Error('missing meter key')
          const port = await globalThis.meterPort(sid + ':' + token, c.port)
          const init = c.toJSON()
          init.candidate = init.candidate.replace(' ' + c.port + ' typ', ' ' + port + ' typ')
          const candidate = new globalThis.RTCIceCandidate(init)
          this.dispatchEvent(
            new globalThis.RTCPeerConnectionIceEvent('icecandidate', { candidate }),
          )
        },
        true,
      )
      this.addEventListener('datachannel', (e) => observe(e.channel))
    }
    get localDescription() {
      const desc = super.localDescription
      if (!desc) return null
      // Send candidates only by trickle. Do not leak unmetered candidates in the description.
      return {
        type: desc.type,
        sdp: desc.sdp
          .replace(/^a=candidate:.*\r\n/gm, '')
          .replace(/^c=IN IP. .+$/gm, 'c=IN IP4 127.0.0.1'),
      }
    }
    createDataChannel(...args) {
      return observe(super.createDataChannel(...args))
    }
    setConfiguration(config) {
      super.setConfiguration({ ...config, iceServers: [] })
    }
  }
  globalThis.readerTraffic = async () => {
    let pairs = 0
    for (const pc of pcs) {
      if (pc.connectionState !== 'connected') continue
      const stats = await pc.getStats()
      for (const t of stats.values()) {
        if (!t.selectedCandidatePairId) continue
        const pair = stats.get(t.selectedCandidatePairId)
        for (const key of [pair.localCandidateId, pair.remoteCandidateId]) {
          const c = stats.get(key)
          if ((c.address || c.ip) !== '127.0.0.1' || c.protocol !== 'udp')
            throw Error('expected loopback UDP')
        }
        pairs++
      }
    }
    return { sent, received, pairs, pcs: pcs.length, byAction }
  }
}
