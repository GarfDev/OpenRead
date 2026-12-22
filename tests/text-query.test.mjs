import { test } from 'node:test'
import assert from 'node:assert/strict'
import { foldSearch, matchesBook, searchTerms } from '../apps/web/library.js'
import { Catalog } from '../apps/web/catalog.js'

const book = {
  id: '0'.repeat(64),
  name: 'scan_033.pdf',
  title: 'Đất nước đứng lên',
  size: 513,
  edition: {
    author: 'Nguyễn Ngọc',
    publisher: 'Văn Học',
    language: 'vi',
    year: 2025,
    isbn: '9780306406157',
  },
}
test('Vietnamese queries match across public fields and preserve display strings', () => {
  const catalog = new Catalog()
  catalog.updateSource('peer:a', { books: new Map([[book.id, book]]) })
  for (const query of [
    'ĐẤT NƯỚC',
    'nung!',
    'Nuoc dat',
    'Nguyễn 2025',
    'van hoc dung ngoc',
    '0-306-40615-2',
    'scan_033.pdf',
    'hoc vi',
    'Nguyen 2024',
    'b'.repeat(64),
  ]) {
    const expected = !['nung!', 'Nguyen 2024', 'b'.repeat(64)].includes(query)
    assert.equal(matchesBook(book, query), expected, query)
    const rows = catalog.rows(
      { query, view: 'all', sort: 'name', direction: 1, language: 'vi' },
      { connected: true },
    )
    assert.equal(rows.length, Number(expected), query)
    if (expected) assert.equal(rows[0].title, 'Đất nước đứng lên')
  }
  assert.deepEqual(searchTerms('Ngọc NGỌC Dat'), ['ngoc', 'dat'])
  assert.equal(foldSearch('🍂 ĐƯỜNG – 日本語'), '🍂 duong – 日本語')
  assert(!matchesBook({ ...book, title: 'f'.repeat(64) }, 'f'.repeat(64)))
})

import { assignments, fullMask, hash } from '../apps/web/peer-index.js'
import { buildTextIndex, chooseTerm, textScore, textSlot } from '../apps/web/text-index.js'

test('hot postings spread across shards with two replicas, then repair after a departure', () => {
  const books = Array.from({ length: 50 }, (_, i) => ({
    ...book,
    id: i.toString(16).padStart(2, '0') + 'a'.repeat(62),
  }))
  for (const n of [9, 8]) {
    const masks = assignments(Array.from({ length: n }, (_, i) => String(i)))
    const replicas = [...masks.values()].map((textShards) =>
      buildTextIndex(
        new Map([
          ['source', { volunteer: true, textShards, books: new Map(books.map((b) => [b.id, b])) }],
        ]),
      ),
    )
    const counts = replicas.map((i) => i.page('dat', 'reader', '', 50).items.length)
    assert(counts.filter((n) => n > 0).length > 2)
    for (const b of books)
      assert.equal(
        [...masks.values()].filter((mask) => mask[textSlot('dat', b.id)] === '1').length,
        2,
      )
  }
})

test('a selective term outranks common terms, stale pages and unassigned postings can be recovered', () => {
  const books = Array.from({ length: 47 }, (_, i) => ({
    ...book,
    id: i.toString(16).padStart(64, '0'),
    title: i === 3 ? 'Đất vườn' : 'Đất nước',
  }))
  const direct = new Map([
    [
      'source',
      { volunteer: true, textShards: fullMask, books: new Map(books.map((b) => [b.id, b])) },
    ],
  ])
  const index = buildTextIndex(direct)
  assert.equal(chooseTerm('đất VƯỜN', [index.coverage]), 'vuon')
  assert.equal(index.page('vuon', 'reader').items[0].id, books[3].id)
  assert.equal(index.page('vuon', 'source').items.length, 0)
  const missing = buildTextIndex(
    new Map([['source', { ...direct.get('source'), textShards: '0'.repeat(64) }]]),
  )
  assert.deepEqual(missing.page('vuon', 'reader').items, [books[3]])
  for (const service of [index, missing]) {
    const found = new Set()
    let after = ''
    do {
      const reply = service.page('dat', 'reader', after)
      assert(reply.items.length <= 20)
      for (const item of reply.items) found.add(item.id)
      assert(!reply.after || reply.after > after)
      after = reply.after
    } while (after)
    assert.equal(found.size, 47)
  }
})

const title = (n, text = 'abcde') => ({
  id: n.toString(16).padStart(64, '0'),
  name: 'x.pdf',
  title: text,
})
const peer = (items, textShards = fullMask) => ({
  books: new Map(items.map((item) => [item.id, item])),
  textShards,
  volunteer: true,
})
const only = (n) => '0'.repeat(n) + '1' + '0'.repeat(63 - n)

function collect(index, term, limit, exclude = 'reader') {
  let cursor = ''
  const ids = []
  do {
    const { items, after } = index.page(term, exclude, cursor, limit)
    assert(items.length <= limit)
    assert.match(after, /^~?(?:[0-9a-f]{64})?$/)
    assert(!after || after > cursor)
    if (after && after !== '~') assert.equal(after.replace(/^~/, ''), items.at(-1)?.id)
    const chunk = items.map((item) => item.id)
    assert.deepEqual(chunk, [...chunk].sort())
    ids.push(...chunk)
    assert.equal(new Set(ids).size, ids.length, 'no repeated digest across pages')
    cursor = after
  } while (cursor)
  return ids
}

test('partial stripes form one indexed phase, followed by disjoint live fallback', () => {
  const [a, b, c, d] = [8, 10, 1, 4].map((n) => title(n))
  const direct = new Map([
    ['one', peer([a], only(textSlot('abc', a.id)))],
    ['two', peer([b], only(textSlot('cde', b.id)))],
    ['unassigned', peer([c, d, a], null)],
  ])
  const index = buildTextIndex(direct)
  assert.deepEqual(index.page('abcde', 'reader', '', 2), { items: [a, b], after: '~' })
  assert.deepEqual(collect(index, 'abcde', 1), [a.id, b.id, c.id, d.id])
  assert.deepEqual(collect(index, 'abcde', 2, 'one'), [b.id, c.id, d.id, a.id])
  assert.deepEqual(index.page('absent', 'reader'), { items: [], after: '' })
})

test('a stale indexed cursor cannot skip a lower unassigned digest or expose withdrawn metadata', () => {
  const [a, b, c, d] = [10, 11, 12, 1].map((n) => title(n))
  const owner = peer([a, b, c])
  const direct = new Map([
    ['owner', owner],
    ['next', peer([d], null)],
  ])
  const index = buildTextIndex(direct)
  const first = index.page('abc', 'reader', '', 1)
  assert.equal(first.after, a.id)
  owner.books.delete(b.id)
  owner.books.set(c.id, title(12, 'withdrawn'))
  assert.deepEqual(index.page('abc', 'reader', first.after, 1), { items: [d], after: '' })
  owner.volunteer = false
  assert.deepEqual(collect(index, 'abc', 2), [d.id])
  direct.delete('owner')
  assert.deepEqual(collect(index, 'abc', 2), [d.id])
})

test('hot digests with a shared prefix split across actual postings and retain two owners', () => {
  const items = Array.from({ length: 128 }, (_, i) => title(i, 'hot'))
  const slots = new Set(items.map((b) => textSlot('hot', b.id)))
  assert(slots.size > 32)
  for (const size of [9, 8, 1]) {
    const masks = assignments(Array.from({ length: size }, (_, i) => String(i)))
    const copies = new Map(items.map((b) => [b.id, 0]))
    for (const mask of masks.values()) {
      const index = buildTextIndex(new Map([['source', peer(items, mask)]]))
      const expected = items.filter((b) => mask[textSlot('hot', b.id)] === '1')
      assert.equal(textScore(index.coverage, 'hot'), expected.length)
      if (expected.length) {
        const { items: hits } = index.page('hot', 'reader', '', 128)
        assert.deepEqual(hits, expected)
        for (const hit of hits) copies.set(hit.id, copies.get(hit.id) + 1)
      }
    }
    for (const n of copies.values()) assert.equal(n, Math.min(2, size))
  }
})

test('a common substring alone does not outrank a complete term, even at saturation', () => {
  const full = buildTextIndex(new Map([['p', peer([title(2)])]])).coverage
  const partial = new Uint8Array(1024)
  partial[hash('abc') % 1024] = 255
  assert(textScore(full, 'abcde') > textScore(partial, 'abcde'))
  assert(textScore(partial, 'abcde') > 0)
  assert.equal(chooseTerm('ab abc abcde', [full, partial]), 'abcde')
  assert.equal(chooseTerm('a 日本語', [null]), '日本語')
  assert.equal(chooseTerm('ab cd', []), '')
  assert.equal(chooseTerm('f'.repeat(64), [full]), '')
})

test('mixed volunteers, duplicate sources and unassigned listings match exhaustive continuation', () => {
  const masks = [...assignments(['a', 'b', 'c', 'd', 'e']).values()]
  const direct = new Map()
  for (let i = 0; i < 10; i++) {
    const books = Array.from({ length: 37 }, (_, j) => {
      const n = (i * 31 + j) % 220
      return { ...book, ...title(n, n % 3 ? 'Đất nước vườn' : 'Mùa gió 日本語') }
    })
    const source = peer(books.reverse(), i < 5 ? masks[i] : null)
    source.volunteer = i !== 2
    direct.set(String(i), source)
  }
  const index = buildTextIndex(direct)
  assert.equal(index.coverage.byteLength, 1024)
  for (const query of [
    'vườn',
    '日本語',
    'MÙA GIÓ',
    'Nguyễn nước',
    '2025',
    '0-306-40615-2',
    'không',
  ]) {
    const term = chooseTerm(query, [index.coverage])
    const expected = new Set()
    const catalog = new Map()
    for (const [id, source] of direct) {
      if (!source.volunteer || id === '1') continue
      for (const value of source.books.values()) {
        catalog.set(value.id, value)
        if (matchesBook(value, query)) expected.add(value.id)
      }
    }
    const seen = collect(index, term, 13, '1')
    assert.deepEqual(
      new Set(seen.filter((id) => matchesBook(catalog.get(id), query))),
      expected,
      query,
    )
  }
})

test('a saturated index still finds a tail item outside the posting budget', () => {
  const direct = new Map()
  const text = 'abcdefghijklmnopqrstuvwxyz0123456789'.repeat(2)
  for (let i = 0; i < 150; i++) {
    const rows = Array.from({ length: 50 }, (_, j) => title(i * 50 + j, text))
    direct.set(String(i), peer(rows))
  }
  const tail = title(7500, 'zzztail')
  direct.set('tail', peer([tail]))
  const index = buildTextIndex(direct)
  assert.equal(textScore(index.coverage, 'abc'), 255)
  assert.equal(textScore(index.coverage, 'zzz'), 0)
  assert.deepEqual(index.page('zzztail', 'reader'), { items: [tail], after: '' })
  assert.deepEqual(index.page('abc', 'reader', '', 0), { items: [], after: '' })
})

test('a lone partial index cannot steer a cold lookup toward a common short term', () => {
  const partial = new Uint8Array(1024)
  partial[hash('ngu') % 1024] = 1
  assert.equal(chooseTerm('NGUYỄN Vườn000055', [partial, null]), 'vuon000055')
  const others = new Uint8Array(1024).fill(5)
  others[hash('ngu') % 1024] = 1
  assert.equal(chooseTerm('NGUYỄN Vườn000055', [partial, others]), 'nguyen')
})
