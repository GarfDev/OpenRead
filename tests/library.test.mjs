import test from 'node:test'
import assert from 'node:assert/strict'
import { classification, byDate, inCategory, validDate } from '../apps/web/library.js'
import { bookMeta, readCatalog } from '../apps/web/swarm.js'

test('date sorting keeps unknown dates last and both bounds are inclusive', () => {
  const books = [{}, { published: '2024-02-29', genre: 'Thơ' }, { published: '2021-01-01' }]
  for (const direction of [1, -1]) {
    const ordered = books.toSorted((a, b) => byDate(a, b, direction))
    assert.equal(ordered.at(-1), books[0])
    assert.equal(ordered[0], books[direction === 1 ? 2 : 1])
  }
  const filters = { genre: 'Thơ', release: 'range', from: '2024-02-29', until: '2024-02-29' }
  assert.deepEqual(
    books.filter((b) => inCategory(b, filters)),
    [books[1]],
  )
  assert.equal(inCategory(books[1], { ...filters, genre: 'Lịch sử' }), false)
  assert.equal(inCategory({}, { release: 'unknown', genre: 'unknown' }), true)
})
test('old peers, invalid metadata and both manifest types are supported', async () => {
  for (const d of ['2023-02-29', '2026-01-32', '0000-04-01', '2026-13-01', true, {}])
    assert(!validDate(d))
  assert.deepEqual(classification({ genre: '<b>', published: 'NaN' }), { genre: '', published: '' })
  const b = await bookMeta(new File(['abc'], 'book.txt'))
  const meta = { genre: 'Truyện ngắn', published: '2024-02-29' }
  const book = { ...b, ...meta }
  assert.equal(readCatalog({ books: [b] }).books.get(b.id).published, '')
  assert.deepEqual(readCatalog({ books: [book] }).books.get(b.id), book)
  assert.deepEqual(
    readCatalog({ books: [], wanted: b.id, partial: { book, have: '1' } }).partial.book,
    book,
  )
})
