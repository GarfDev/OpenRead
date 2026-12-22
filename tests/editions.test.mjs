import assert from 'node:assert/strict'
import test from 'node:test'
import { groupBooks, isbn13 } from '../apps/web/editions.js'
import { byDate, cleanEdition, inCategory, publication } from '../apps/web/library.js'
import { readSummaries, publicBook } from '../apps/web/swarm.js'
import { Catalog } from '../apps/web/catalog.js'
import { buildIndex, fullMask } from '../apps/web/peer-index.js'

const isbn = '9780306406157'
const author = 'A. Writer'
const book = (n, edition = { author }, title = 'The Orchard') => ({
  id: String(n).padStart(64, '0'),
  name: 'scan-' + n + '.pdf',
  size: 1,
  title,
  edition: cleanEdition(edition),
})
test('ISBN-10 and ISBN-13 use one checked identifier', () => {
  assert.equal(isbn13('0-306-40615-2'), isbn)
  assert.equal(isbn13('0-8044-2957-x'), '9780804429573')
  assert.equal(isbn13('978 0 306 40615 7'), isbn)
  for (const value of [
    null,
    {},
    '0000000000',
    '1234567890128',
    '9780306406158',
    '0-306-40615-1',
    '978030640615',
  ])
    assert.equal(isbn13(value), '')
  assert.equal(
    cleanEdition({ author: 'bad\u202ename', language: 'english', year: -1, isbn: '1234' }),
    undefined,
  )
  assert.equal(cleanEdition({ author: '桜'.repeat(160) }), undefined)
})
test('one work, two editions, three separate downloads and one redundant source', () => {
  const one = book(1, { author, isbn: '0306406152', language: 'EN' })
  const two = {
    ...book(2, { author: 'A. WRITER', isbn, language: 'en' }, 'The  Orchard'),
    name: 'second.epub',
  }
  const three = book(
    3,
    { author, language: 'vi', year: 2020, publisher: 'NXB', originalTitle: 'The Orchard' },
    'Vườn cây',
  )
  const catalog = new Catalog()
  for (const [i, b] of [one, two, three, { ...one, name: 'renamed.pdf' }].entries())
    catalog.updateSource(i, { books: readSummaries([b]) })
  const rows = (query = '') =>
    catalog.rows(
      { query, view: 'all', sort: 'name', direction: 1, language: 'en' },
      { connected: true },
    )
  const works = groupBooks(rows())
  assert.equal(works.length, 1)
  assert.equal(works[0].count, 3)
  assert.deepEqual(
    [...works[0].editions.values()].map((files) => files.length),
    [2, 1],
  )
  assert.equal(rows('scan-1')[0].seed, 2)
  assert.equal(rows('writer').length, 3)
  assert.equal(rows(isbn).length, 2)
  assert.equal(groupBooks(rows('second.epub'))[0].count, 1)
  assert.equal(publicBook(three).edition.originalTitle, 'The Orchard')
  const index = buildIndex([
    ['origin', { shards: fullMask, volunteer: true, books: readSummaries([one, two, three]) }],
  ])
  assert.equal(index.find('writer', 'reader', 20).length, 3)
  assert.equal(index.find('orchard', 'reader', 20).length, 3)
  assert.equal(index.find(isbn, 'reader', 20).length, 2)
})
test('conflicting editions, unknown authors and fuzzy suggestions never combine file identities', () => {
  const first = { author, language: 'vi', publisher: 'NXB', year: 2020 }
  const variants = [
    first,
    first,
    { ...first, year: 2021 },
    { ...first, language: 'en' },
    { ...first, publisher: 'Other' },
    { author },
    { author },
  ]
  const [work] = groupBooks(
    variants.map((e, i) => book(i, e, 'Vườn cây'.normalize(i % 2 ? 'NFC' : 'NFD'))),
  )
  assert.equal(work.editions.size, 6)
  assert.equal(
    groupBooks([book(1, {}), book(2, {}), book(3), book(4, { author: 'Someone else' })]).length,
    4,
  )
  const hints = groupBooks([book(1), book(2, { author }, 'The Orcharrd')])
  assert.equal(hints.length, 2)
  assert.equal(hints[1].similar, 'The Orchard')
  assert.equal(
    groupBooks([book(1, { author }, 'The Orchard 1'), book(2, { author }, 'The Orchard 2')])[0]
      .similar,
    undefined,
  )
})

test('year-only editions participate in sorting and overlap date ranges', () => {
  const row = book(1, { year: 2023 })
  assert.equal(publication(row), '2023')
  assert.equal(inCategory(row, { release: 'unknown' }), false)
  assert.equal(inCategory(row, { release: 'range', from: '2023-05-01', until: '2023-05-31' }), true)
  assert.equal(inCategory(row, { release: 'range', from: '2024-01-01' }), false)
  assert.ok(byDate(row, { published: '2024-01-01' }, 1) < 0)
  assert.ok(byDate(row, {}, -1) < 0)
  assert.equal(groupBooks([book(1, { author }, 'C'), book(2, { author }, 'C#')]).length, 2)
})
