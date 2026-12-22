// Offline topology model. Run each size in a fresh process, e.g.
// node benchmarks/neighbors-benchmark.mjs 1000
// A request by either end opens one undirected edge. Assume perfect delivery,
// coalesced offers and no retries. A wave counts new pairs, not live ICE work.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { idleTargets, neighborIds } from '../apps/web/neighbors.js'
import { ROUTING_BYTES } from '../apps/web/peer-index.js'

const n = Number(process.argv[2] ?? 80)
assert(Number.isSafeInteger(n) && n >= 6)
const cpu = process.cpuUsage()
const id = (i) =>
  createHash('sha256')
    .update('peer-' + i)
    .digest('hex')
const ids = Array.from({ length: n }, (_, i) => id(i))
const rank = new Map(ids.map((key, i) => [key, i]))
const reader = ids[0]
const mesh = (size) => (size * (size - 1)) / 2
const rows = []
let graph, attempts, peakWave
function reset() {
  graph = new Map()
  attempts = peakWave = 0
}
function link(a, b) {
  if (graph.get(a).has(b)) return
  assert.notEqual(a, b)
  graph.get(a).add(b)
  graph.get(b).add(a)
  attempts++
}
function wave(join, select) {
  const before = attempts
  for (const key of join) graph.set(key, new Set())
  for (const key of graph.keys()) for (const next of select(key)) link(key, next)
  peakWave = Math.max(peakWave, attempts - before)
}
function common(join) {
  wave(join, (key) => neighborIds(key, graph.keys(), graph.get(key).size))
}
function lose(keys) {
  for (const key of keys) {
    for (const other of graph.get(key)) graph.get(other).delete(key)
    graph.delete(key)
  }
}
function report(scenario) {
  const degrees = [...graph.values()].map((s) => s.size)
  const edges = degrees.reduce((a, b) => a + b, 0) / 2
  const distance = new Map([[reader, 0]])
  for (const [key, hops] of distance) {
    for (const next of graph.get(key)) if (!distance.has(next)) distance.set(next, hops + 1)
  }
  const full = mesh(graph.size)
  rows.push({
    scenario,
    peers: graph.size,
    full,
    edges,
    percent: +((100 * edges) / full).toFixed(2),
    attempts,
    peakWave,
    largestDegree: Math.max(...degrees),
    readerDegree: graph.get(reader).size,
    lastDegree: graph.get(ids.at(-1))?.size,
    withinTwo: [...distance.values()].filter((d) => d > 0 && d <= 2).length,
    reachable: distance.size - 1,
    farthest: Math.max(...distance.values()),
    // Initial routing payload only if both endpoints volunteer. Excludes refreshes.
    maskBytes: 2 * ROUTING_BYTES * attempts,
  })
}

reset()
common(ids)
report('simultaneous')
assert.equal(rows[0].reachable, n - 1)
assert(rows[0].edges < mesh(n))
// Deliberately isolate the reader. Keep every surviving link when views heal.
const lost = [...graph.get(reader)]
lose(lost)
report('lost-neighbors')
assert.equal(rows.at(-1).reachable, 0)
common([])
report('rediscovered')
assert.equal(rows.at(-1).reachable, graph.size - 1)
common(lost)
report('rejoined')
assert.equal(rows.at(-1).reachable, n - 1)

// The ring is rotationally symmetric. Cache the offsets returned by the
// actual selector for each length to avoid sorting every prefix for every peer.
const offsets = new Map()
function select(ring, i) {
  if (!offsets.has(ring.length)) {
    const selected = neighborIds(ring[0], ring)
    offsets.set(
      ring.length,
      [...selected].map((key) => ring.indexOf(key)),
    )
  }
  const result = offsets.get(ring.length).map((step) => ring[(i + step) % ring.length])
  if (ring.length <= 12 || ring.length === n)
    assert.deepEqual(new Set(result), neighborIds(ring[i], ring))
  return result
}
for (const replay of [true, false]) {
  reset()
  const ordered = []
  const views = new Map()
  for (const key of ids) {
    ordered.push(key)
    ordered.sort()
    views.set(key, [])
    wave([key], (self) => {
      // Without relay history or replies, a listener learns later arrivals
      // from announcements and earlier peers from open channels.
      const ring = replay ? ordered : views.get(self)
      if (!replay) {
        ring.push(key)
        ring.sort()
      }
      const picked = idleTargets(select(ring, ring.indexOf(self)), graph.get(self).size)
      if (!replay) {
        for (const peer of picked) {
          if (rank.get(self) < rank.get(peer) && !graph.get(self).has(peer))
            views.get(peer).push(self)
        }
      }
      return picked
    })
  }
  report(replay ? 'sequential' : 'no-replay')
  assert.equal(rows.at(-1).reachable, n - 1)
  if (!replay) {
    assert.equal(views.get(ids.at(-1)).length, graph.get(ids.at(-1)).size + 1)
    common([])
    report('after-reannounce')
  }
}

// Worst position for a known source: probe each non-neighbor once, in
// sequence. 20 ms per success is a model input, not an RTC timing claim.
reset()
common(ids)
const outside = ids.filter((key) => key !== reader && !graph.get(reader).has(key))
for (const key of outside) link(reader, key)
report('one-reader-exhaustive')
assert.equal(graph.get(reader).size, n - 1)
// If half of the group expands exhaustively (or dials like an older
// client), any pair involving them becomes direct and stays open.
for (const key of ids.slice(1, Math.ceil(n / 2))) {
  for (const other of ids) if (other !== key) link(key, other)
}
report('half-exhaustive')
// Rotate one fourth of the non-reader keys per wave with a common view.
reset()
common(ids)
const rotating = ids.slice(1)
const batch = Math.floor(n / 4)
for (let i = 0; i < 3; i++) {
  lose(rotating.splice(0, batch))
  const newcomers = Array.from({ length: batch }, (_, j) => id(n + i * batch + j))
  rotating.push(...newcomers)
  common(newcomers)
  report('churn-' + (i + 1))
  assert.equal(rows.at(-1).reachable, n - 1)
}
const { user, system } = process.cpuUsage(cpu)
console.log(
  JSON.stringify({
    n,
    fullEdges: mesh(n),
    fullMaskBytes: 2 * ROUTING_BYTES * mesh(n),
    outside: outside.length,
    serialLastMs: 20 * outside.length,
    rows,
    cpuMs: (user + system) / 1000,
    peakRSSMiB: process.resourceUsage().maxRSS / 1024,
  }),
)
