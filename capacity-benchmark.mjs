// Offline Node 24. Run each size in a fresh process:
// node capacity-benchmark.mjs hosts 40
// node capacity-benchmark.mjs volunteers 8
// For b711684 run from its source tree with this file on stdin:
// node --input-type=module - hosts 40 --baseline < /path/to/capacity-benchmark.mjs
// Real client logic and signatures, simulated 20 ms RTT. CPU and RSS include the mock hosts.
// Bytes count application messages both ways, excluding transport headers and ICE.
// Only the last host has a hit. The last volunteer also has a false-negative routing mask.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { v2 } from 'nostr-tools/nip44'
import { createDiscovery } from './discovery.js'
import { rtcHosts } from './rtc-hosts.js'
import { ROUTING_BYTES } from './peer-index.js'

const [mode, size] = process.argv.slice(2)
const baseline = process.argv.includes('--baseline')
const hostSearch =
  baseline || mode !== 'hosts' ? null : (await import('./host-search.js')).hostSearch
const count = Number(size)
assert(['hosts', 'volunteers'].includes(mode) && Number.isSafeInteger(count) && count > 0)
const query = 'orchard'
const book = { name: query + '.txt', id: 'b'.repeat(64), size: 1 }
const stats = {
  mode,
  count,
  baseline,
  attempts: 0,
  peak: 0,
  searches: 0,
  signaling: 0,
  data: 0,
  hitMs: null,
}
const epoch = 1700000000000
mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: epoch })
const elapsed = () => Date.now() - epoch
Object.defineProperty(performance, 'now', { value: elapsed })
const signal = new AbortController().signal
let active = 0
const starts = []
const reached = new Set()
function start() {
  stats.attempts++
  stats.peak = Math.max(stats.peak, ++active)
  starts.push(elapsed())
}
async function advance(ms) {
  await setImmediate()
  for (let i = 0; i < ms; i += 5) {
    mock.timers.tick(5)
    await setImmediate()
  }
}

async function hosts() {
  const topic = 'openread-rtc-v1'
  const sockets = []
  const keys = new Map()
  const pcs = []
  const second = { name: 'second.txt', id: 'c'.repeat(64), size: 1 }
  let pending = 0,
    peak = 0
  const deliver = (event) => {
    const data = JSON.stringify(['EVENT', topic, event])
    stats.signaling += Buffer.byteLength(data)
    sockets[0].onmessage({ data })
  }
  const sign = (secret, fields) =>
    finalizeEvent({ created_at: Math.floor(Date.now() / 1000), ...fields }, secret)
  Object.defineProperty(navigator, 'onLine', { value: true })
  globalThis.WebSocket = class {
    readyState = 1
    constructor() {
      sockets.push(this)
    }
    close() {}
    send(raw) {
      stats.signaling += Buffer.byteLength(raw)
      const [type, offer] = JSON.parse(raw)
      if (type !== 'EVENT' || this !== sockets[0]) return
      reached.add(offer.tags[0][1])
      const host = keys.get(offer.tags[0][1])
      const key = v2.utils.getConversationKey(host.secret, offer.pubkey)
      const pc = pcs[Number(v2.decrypt(offer.content, key))]
      pc.hit = host.hit
      const sdp = 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
      const answer = sign(host.secret, {
        kind: 20746,
        tags: [['p', offer.pubkey]],
        content: v2.encrypt(JSON.stringify({ offer: offer.id, sdp }), key),
      })
      setTimeout(() => deliver(answer), 20)
    }
  }
  globalThis.RTCPeerConnection = class {
    iceGatheringState = 'complete'
    constructor() {
      start()
      this.id = pcs.push(this) - 1
    }
    createOffer() {
      return { sdp: String(this.id) }
    }
    setLocalDescription(desc) {
      this.localDescription = desc
    }
    async setRemoteDescription() {
      this.dc.onopen()
    }
    createDataChannel() {
      this.dc = {
        readyState: 'open',
        send: (raw) => {
          const { op, seq, query: term } = JSON.parse(raw)
          assert(['ping', 'search'].includes(op))
          if (op === 'search') {
            stats.searches++
            peak = Math.max(peak, ++pending)
          }
          const result = term === query ? book : second
          const body = op === 'ping' ? 'a'.repeat(64) : JSON.stringify(this.hit ? [result] : [])
          const data = new ArrayBuffer(5 + body.length)
          new DataView(data).setUint32(0, seq)
          new Uint8Array(data)[4] = 1
          new Uint8Array(data, 5).set(Buffer.from(body))
          stats.data += Buffer.byteLength(raw) + data.byteLength
          setTimeout(() => {
            if (op === 'search') pending--
            this.dc.onmessage({ data })
          }, 20)
        },
      }
      return this.dc
    }
    close() {
      active--
    }
  }
  const peers = new Map()
  const pass = (term) => hostSearch?.(peers, term, signal, (s) => s.search(term, signal))
  let search = pass(query)
  const client = rtcHosts(
    (id, source) => {
      const previous = peers.get(id)
      if (source) peers.set(id, source)
      else peers.delete(id)
      if (source?.books.has(book.id)) stats.hitMs ??= elapsed()
      if (source?.search === previous?.search && source?.revision === previous?.revision) return
      if (baseline) source?.search(query, signal).catch(() => {})
      else search()
    },
    () => false,
    () => {},
  )
  client.configure(true)
  for (const socket of sockets) socket.onopen()
  client.query(query)
  search?.()
  for (let i = 0; i < count; i++) {
    const secret = generateSecretKey()
    keys.set(getPublicKey(secret), { secret, hit: i === count - 1 })
  }
  const announce = () => {
    for (const { secret } of keys.values())
      deliver(sign(secret, { kind: 20744, tags: [['t', topic]], content: '' }))
  }
  announce()
  for (let i = 0; i < 4; i++) {
    await advance(15000)
    if (i < 3) announce()
  }
  // Repeat on already connected hosts with a new query and an uncached result.
  const before = elapsed()
  const searches = stats.searches
  peak = 0
  search = pass('second')
  client.query('second')
  let done = false
  const warm = baseline
    ? Promise.all([...peers.values()].map((s) => s.search('second', signal)))
    : search()
  warm.then(() => {
    done = true
  })
  while (!done && elapsed() - before < 60000) await advance(5)
  assert(done)
  stats.warm = {
    requests: stats.searches - searches,
    peak,
    ms: elapsed() - before,
    hit: [...peers.values()].some((s) => s.books.has(second.id)),
  }
  client.configure(false)
  assert.equal(active, 0)
  assert(stats.attempts && stats.searches)
}

async function volunteers() {
  const direct = new Map()
  for (let i = 0; i < count; i++)
    direct.set(String(i), {
      volunteer: true,
      indexed: true,
      books: new Map(),
      coverage: new Uint8Array(ROUTING_BYTES).fill(i === count - 1 ? 0 : 255),
    })
  const session = {
    makeAction() {
      return {
        onReceive() {},
        onRequest() {},
        async request(payload, { target }) {
          assert.equal(payload.query, query)
          assert(!reached.has(target))
          reached.add(target)
          start()
          stats.searches++
          const books = Number(target) === count - 1 ? [book] : []
          stats.data +=
            Buffer.byteLength(JSON.stringify(payload)) + Buffer.byteLength(JSON.stringify(books))
          await new Promise((resolve) => setTimeout(resolve, 20))
          active--
          return books
        },
      }
    },
  }
  const client = createDiscovery({ session, direct, onSource() {} })
  let done = false
  const search = client.search(query, signal).then((n) => {
    done = true
    if (n) stats.hitMs = elapsed()
  })
  while (!done && elapsed() < 60000) await advance(10)
  assert(done)
  await search
  client.close()
}

const cpu = process.cpuUsage()
await (mode === 'hosts' ? hosts() : volunteers())
const { user, system } = process.cpuUsage(cpu)
let peakPerSecond = 0,
  minGapMs = null,
  left = 0
for (const [i, ms] of starts.entries()) {
  if (i) minGapMs = Math.min(minGapMs ?? Infinity, ms - starts[i - 1])
  while (ms - starts[left] >= 1000) left++
  peakPerSecond = Math.max(peakPerSecond, i + 1 - left)
}
console.log({
  ...stats,
  distinct: reached.size,
  peakPerSecond,
  minGapMs,
  elapsedMs: elapsed(),
  cpuMs: (user + system) / 1000,
  peakRSSMiB: process.resourceUsage().maxRSS / 1024,
})
mock.timers.reset()
