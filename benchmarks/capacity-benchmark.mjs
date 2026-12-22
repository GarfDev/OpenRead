// Offline Node 24. Run each size in a fresh process:
// node benchmarks/capacity-benchmark.mjs hosts 40
// node benchmarks/capacity-benchmark.mjs hosts 80 --routing [--compact] [--saturated] [--stale] [--miss]
// --compact advertises routingCompact in addition to legacy routing. To test a pre-marker
// browser, run from that source tree with this updated harness on stdin:
// node --input-type=module - hosts 80 --compact --saturated --expect-legacy < /path/to/benchmarks/capacity-benchmark.mjs
// node benchmarks/capacity-benchmark.mjs volunteers 8
// For v0.20 (277f5fe) run from its source tree:
// node --input-type=module - hosts 80 < /path/to/benchmarks/capacity-benchmark.mjs
// For b711684 run from its source tree with this file on stdin:
// node --input-type=module - hosts 40 --baseline < /path/to/benchmarks/capacity-benchmark.mjs
// Real client logic and signatures, simulated 20 ms RTT. CPU and RSS include the mock hosts.
// cold/warm bytes count search RPCs only. Total includes signaling, routing and
// heartbeats over 60 s plus the warm query, excluding transport headers and ICE.
// Only the last host has a hit unless --miss. --stale sends mismatched routing revisions.
// The last volunteer has a false-negative routing mask.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { v2 } from 'nostr-tools/nip44'

// On stdin, Node resolves imports from the older checkout's flat source tree.
const src = process.argv[1] === '-' ? '.' : '../apps/web'
const { createDiscovery } = await import(`${src}/discovery.js`)
const { rtcHosts } = await import(`${src}/rtc-hosts.js`)
const { ROUTING_BYTES } = await import(`${src}/peer-index.js`)

const [mode, size, ...flags] = process.argv.slice(2)
const baseline = flags.includes('--baseline')
const saturated = flags.includes('--saturated')
const stale = flags.includes('--stale')
const compact = flags.includes('--compact')
const expectLegacy = flags.includes('--expect-legacy')
const routing = flags.includes('--routing') || compact || saturated || stale
const miss = flags.includes('--miss')
assert(
  flags.every((f) =>
    [
      '--baseline',
      '--routing',
      '--compact',
      '--expect-legacy',
      '--saturated',
      '--stale',
      '--miss',
    ].includes(f),
  ),
)
assert(!expectLegacy || compact, '--expect-legacy requires --compact')
if (routing || miss) assert(mode === 'hosts' && !baseline)
const { hostSearch, routingBits } =
  baseline || mode !== 'hosts' ? {} : await import(`${src}/host-search.js`)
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

// One shared synthetic catalog of 100³ distinct three-character titles. Like Rust,
// skip hashing the rest once every bit is set. This models routing, not index build cost.
function saturatedMask() {
  const mask = Buffer.alloc(1024)
  const bits = new Set()
  for (let i = 0; i < 1_000_000; i++) {
    const title = String.fromCharCode(
      0x4e00 + Math.floor(i / 10000),
      0x4e00 + (Math.floor(i / 100) % 100),
      0x4e00 + (i % 100),
    )
    for (const bit of routingBits(title)) {
      bits.add(bit)
      mask[bit >>> 3] |= 1 << (bit & 7)
    }
    if (bits.size === mask.length * 8) {
      stats.saturatedAt = i + 1
      break
    }
  }
  assert(mask.every((byte) => byte === 255))
  return mask
}

async function hosts() {
  const topic = 'openread-rtc-v1'
  const sockets = []
  const keys = new Map()
  const pcs = []
  const second = { name: 'second.txt', id: 'c'.repeat(64), size: 1 }
  const otherMask = saturated ? saturatedMask() : Buffer.alloc(1024)
  const hitMask = Buffer.from(otherMask)
  if (routing) {
    for (const name of [book.name, second.name])
      for (const bit of routingBits(name)) hitMask[bit >>> 3] |= 1 << (bit & 7)
  }
  stats.routing = {
    enabled: routing,
    compact,
    stale,
    requests: 0,
    requestsV2: 0,
    markers: 0,
    bytes: 0,
  }
  stats.miss = miss
  let searchBytes = 0,
    lastReplyMs = null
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
      pc.revision = host.revision
      const sdp = 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
      const answer = sign(host.secret, {
        kind: 20746,
        tags: [['p', offer.pubkey]],
        content: v2.encrypt(
          JSON.stringify({
            offer: offer.id,
            sdp,
            routing: routing ? 1 : undefined,
            routingCompact: compact ? 1 : undefined,
          }),
          key,
        ),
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
          const isRouting = op === 'routing' || op === 'routing2'
          assert(isRouting || op === 'ping' || op === 'search')
          if (op === 'search') {
            stats.searches++
            peak = Math.max(peak, ++pending)
          }
          const result = term === query ? book : second
          let body
          if (isRouting) {
            const revision = stale ? '0'.repeat(64) : this.revision
            const mask = this.hit ? hitMask : otherMask
            const marker = op === 'routing2' && compact && mask.every((b) => b === 255)
            if (op === 'routing2') stats.routing.requestsV2++
            if (marker) stats.routing.markers++
            body = Buffer.concat([Buffer.from(revision), marker ? Buffer.from([255]) : mask])
          } else if (op === 'ping') body = Buffer.from(this.revision)
          else body = Buffer.from(JSON.stringify(this.hit ? [result] : []))
          const data = new ArrayBuffer(5 + body.length)
          new DataView(data).setUint32(0, seq)
          new Uint8Array(data)[4] = 1
          new Uint8Array(data, 5).set(body)
          const bytes = Buffer.byteLength(raw) + data.byteLength
          stats.data += bytes
          if (isRouting) {
            stats.routing.requests++
            stats.routing.bytes += bytes
          }
          if (op === 'search') searchBytes += bytes
          setTimeout(() => {
            if (op === 'search') {
              pending--
              lastReplyMs = elapsed()
            }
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
    const revision = (i + 1).toString(16).padStart(64, '0')
    keys.set(getPublicKey(secret), { secret, revision, hit: !miss && i === count - 1 })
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
  stats.cold = { requests: searches, peak, lastReplyMs, bytes: searchBytes }
  stats.routing.accepted = [...peers.values()].filter((s) => s.routing).length
  assert.equal(stats.routing.accepted, routing && !stale ? peers.size : 0)
  const expectedV2 = compact && !expectLegacy ? stats.routing.requests : 0
  assert.equal(stats.routing.requestsV2, expectedV2)
  assert.equal(stats.routing.markers, saturated ? expectedV2 : 0)
  if (routing && peers.size === count) assert.equal(stats.routing.requests, count)
  if (saturated && !stale) {
    const full = new Uint8Array(otherMask)
    for (const source of peers.values()) assert.deepEqual(source.routing, full)
  }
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
    bytes: searchBytes - stats.cold.bytes,
    peak,
    ms: elapsed() - before,
    hit: [...peers.values()].some((s) => s.books.has(second.id)),
  }
  if (!baseline && peers.size === count) {
    assert.equal(stats.hitMs !== null, !miss)
    assert.equal(stats.warm.hit, !miss)
    if (miss || saturated || stale) assert.equal(stats.warm.requests, count)
    else if (routing) assert.equal(stats.warm.requests, 1)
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
  totalBytes: stats.signaling + stats.data,
  distinct: reached.size,
  peakPerSecond,
  minGapMs,
  elapsedMs: elapsed(),
  cpuMs: (user + system) / 1000,
  peakRSSMiB: process.resourceUsage().maxRSS / 1024,
})
mock.timers.reset()
