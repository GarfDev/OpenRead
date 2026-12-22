import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assignments, buildIndex, findNearby, covers, validMask } from '../apps/web/peer-index.js'
import { hostHints } from '../apps/web/webseeds.js'

const book = { name: 'Chiếc Lá 🍂.pdf', title: 'The Orchard', size: 200, id: 'a'.repeat(64) }
const candidates = ['p', 'q', 'r', 's', 't']
test('each shard has two owners and only affected replicas move on leave', () => {
  const before = assignments(candidates)
  assert.deepEqual(before, assignments(candidates.toReversed()))
  const after = assignments(candidates.slice(1))
  for (let i = 0; i < 64; i++) {
    const owners = (table) => [...table.keys()].filter((id) => table.get(id)[i] === '1')
    assert.equal(owners(before).length, 2)
    assert.equal(owners(after).length, 2)
    for (const id of owners(before)) if (id !== 'p') assert(owners(after).includes(id))
  }
  assert(!validMask('1'.repeat(65)))
  assert(!validMask(['1'.repeat(64)]))
})

test('only assigned owners can return a literal match or digest, including after churn', () => {
  for (const ids of [candidates, candidates.slice(1), ['q']]) {
    const indexes = [...assignments(ids).values()].map((shards) =>
      buildIndex([['origin', { shards, volunteer: true, books: new Map([[book.id, book]]) }]]),
    )
    for (const q of ['ếc lá', 'á 🍂', 'orchard', book.id]) {
      const hits = indexes.filter((index) => index.find(q, 'reader', 20).length)
      assert.equal(hits.length, Math.min(2, ids.length))
      for (const index of hits) {
        assert(covers(index.coverage, q))
        assert.deepEqual(index.find(q, 'origin', 20), [])
        assert.deepEqual(index.find('ếc lúa', 'reader', 20), [])
      }
    }
  }
})

test('untrusted host hints require a valid matching listing and a safe origin', () => {
  const hint = { origin: 'https://books.invalid', book }
  const input = [
    hint,
    { ...hint, origin: 'http://evil.invalid' },
    { ...hint, book: { ...book, size: -1 } },
    null,
  ]
  assert.deepEqual([...hostHints(input, 'ếc lá')], [[hint.origin, book.title]])
  assert.equal(hostHints(input, 'orchard').get(hint.origin), book.title)
  assert.equal(hostHints(input, 'oops').size, 0)
  assert.equal(hostHints(Array(6).fill(hint), 'ếc lá').size, 0)
})

test('fallback only searches current volunteer summaries, excluding the requester', () => {
  const peer = (id, volunteer = true) => ({ volunteer, books: new Map([[id, { ...book, id }]]) })
  const direct = new Map([
    ['reader', peer('b'.repeat(64))],
    ['private', peer('c'.repeat(64), false)],
    ['first', peer(book.id)],
    ['duplicate', peer(book.id)],
    ['second', peer('d'.repeat(64))],
  ])
  const find = (query, limit = 20) => findNearby(direct, query, 'reader', limit)
  assert.deepEqual(find('orchard', 1), [book])
  assert.equal(find('ếc lá').length, 2)
  assert.deepEqual(find(book.id), [book])
  direct.get('second').books.values().next().value.title = book.id
  direct.delete('first')
  direct.delete('duplicate')
  assert.deepEqual(find(book.id), [])
  assert.deepEqual(find('unrelated'), [])
})

test('only negotiated sparse masks accept ordered nonzero counters and never truncate dense data', async () => {
  const { packMask, unpackMask } = await import('../apps/web/peer-index.js')
  const a = new Uint8Array(1024)
  assert.equal(packMask(a).length, 1)
  a[0] = 1
  a[5] = 127
  a[1023] = 255
  const p = packMask(a)
  assert.equal(p.length, 10)
  assert.deepEqual(unpackMask(p, true), a)
  assert(!unpackMask(p, false))
  assert.deepEqual(unpackMask(a, false), a)
  for (const invalid of [
    [],
    [2],
    [1, 0],
    [1, 4, 0, 1],
    [1, 0, 0, 0],
    [1, 0, 1, 2, 0, 0, 1],
    [1, 0, 1, 2, 0, 1, 2],
  ])
    assert(!unpackMask(Uint8Array.from(invalid), true))
  a.fill(1)
  assert.equal(packMask(a), a)
})

test('a reduced volunteer owns less work without holes after rebalancing', () => {
  const ids = Array.from({ length: 32 }, (_, i) => 'v' + i)
  const count = (map, subset) =>
    [...subset].reduce((n, id) => n + map.get(id).replaceAll('0', '').length, 0)
  const normal = assignments(ids)
  const low = new Set(ids.slice(0, 16))
  const reduced = assignments(ids, (id) => low.has(id))
  assert.equal(count(reduced, ids), 128)
  assert(count(reduced, low) < count(normal, low))
  assert.deepEqual(
    assignments(ids, () => true),
    normal,
  )
  for (let i = 0; i < 64; i++)
    assert.equal([...reduced.values()].filter((mask) => mask[i] === '1').length, 2)
})
