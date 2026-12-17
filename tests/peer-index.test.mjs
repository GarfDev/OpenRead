import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assignments, buildIndex, covers, validMask } from '../peer-index.js'
import { hostHints } from '../webseeds.js'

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
