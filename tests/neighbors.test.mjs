import test from 'node:test'
import assert from 'node:assert/strict'
import { neighborIds } from '../apps/web/neighbors.js'

test('small communities keep direct links, including the last arrival', () => {
  assert.equal(neighborIds('a', ['a']).size, 0)
  assert.deepEqual(neighborIds('b', ['e', 'e', 'a', 'd', 'c']), new Set(['a', 'c', 'd', 'e']))
})

test('a common roster gives reciprocal, connected, sparse paths through churn', () => {
  const roster = Array.from({ length: 128 }, (_, i) => String(i))
  for (const peers of [roster, roster.filter((_, i) => i % 3), ['new', ...roster]]) {
    const edges = new Map(peers.map((id) => [id, neighborIds(id, peers)]))
    const seen = new Set([peers[0]])
    for (const id of seen) {
      const neighbors = edges.get(id)
      assert.ok(neighbors.size <= 2 * Math.ceil(Math.log2(peers.length)))
      assert.ok(!neighbors.has(id))
      for (const next of neighbors) {
        assert.ok(edges.get(next).has(id))
        seen.add(next)
      }
    }
    assert.equal(seen.size, peers.length)
  }
})

test('serial joins keep the ring connected without accumulating every shifted shortcut', () => {
  const peers = new Map()
  for (let i = 0; i < 80; i++) {
    const id = String(i).padStart(2, '0')
    peers.set(id, new Set())
    for (const [key, live] of peers)
      for (const other of neighborIds(key, peers.keys(), live.size)) {
        live.add(other)
        peers.get(other).add(key)
      }
  }
  let edges = 0
  for (const [key, live] of peers) {
    assert.ok(live.has(String((Number(key) + 1) % peers.size).padStart(2, '0')))
    edges += live.size
  }
  assert.ok(edges / 2 < peers.size * Math.ceil(Math.log2(peers.size)) * 2)
})
