import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Catalog } from '../apps/web/catalog.js'
import { CHUNK, MAX_BOOKS, readCatalog, bookMeta } from '../apps/web/swarm.js'

const file = new File(['a'.repeat(CHUNK) + 'b'], 'Story.txt')
const book = { ...(await bookMeta(file)), genre: 'Truyện ngắn', published: '2020-06-04' }
const { id } = book
const connected = { connected: true }
const filters = { view: 'all', sort: 'published', direction: -1, language: 'en' }

test('a renamed file replacing a local copy with the same bytes has its own sharing choice', () => {
  const catalog = new Catalog()
  catalog.addVerified(book, file)
  assert(!catalog.seeds.has(id))
  const personal = { ...book, name: 'Personal.txt' }
  catalog.addVerified(personal, file, { share: true })
  assert(catalog.setSharing(id, false))
  assert.deepEqual(catalog.announcement().books, [])
})

test('reading a piece requires a complete local copy, consent and a valid index', async () => {
  const catalog = new Catalog()
  assert.equal(catalog.setSharing(id, true), false)
  catalog.addVerified(book, file)
  assert.deepEqual(catalog.announcement().books, [])
  await assert.rejects(catalog.readPiece({ id, index: 0 }))
  assert(catalog.setSharing(id, true))
  assert.deepEqual(catalog.announcement().books, [book])
  for (const index of [-1, 0.5, 2, '0']) await assert.rejects(catalog.readPiece({ id, index }))
  assert.deepEqual(await catalog.readPiece({ id, index: 1 }), Uint8Array.of(98))
  catalog.removeLocal(id)
  assert.deepEqual(catalog.announcement().books, [])
  await assert.rejects(catalog.readPiece({ id, index: 1 }))
})

test('withdrawing consent or replacing a file during an asynchronous read stops the upload', async () => {
  for (const replace of [false, true]) {
    const catalog = new Catalog()
    catalog.addVerified(book, file, { share: true })
    const pending = catalog.readPiece({ id, index: 1 })
    if (replace) catalog.addVerified(book, new Blob([file]), { share: true })
    else catalog.setSharing(id, false)
    await assert.rejects(pending, /withdrawn/)
  }
})

test('downloads that finish after the seed limit is reached still stay local', () => {
  const catalog = new Catalog()
  for (let i = 0; i < MAX_BOOKS; i++)
    catalog.addVerified({ ...book, id: i.toString(16).padStart(64, '0') }, file, { share: true })
  catalog.addVerified(book, file, { share: true })
  assert(catalog.local.has(id))
  assert(!catalog.seeds.has(id))
  assert.equal(catalog.announcement().books.length, MAX_BOOKS)
})

test('a conflicting source cannot replace local or active manifests or count as coverage', () => {
  for (const local of [true, false]) {
    const catalog = new Catalog()
    const other = { ...book, parts: ['0'.repeat(64), book.parts[1]] }
    if (local) catalog.addVerified(book, file)
    else catalog.updateSource('first', readCatalog({ books: [book] }))
    catalog.updateSource('first', readCatalog({ books: [other] }), local ? undefined : id)
    assert.deepEqual(catalog.books.get(id).parts, book.parts)
    assert.equal(catalog.describe(book, connected).seed, 0)
    assert.equal(catalog.describe(book, connected).available, false)
  }
})

test('legacy partial sources must cover every index of the same manifest', () => {
  const catalog = new Catalog()
  const partial = (have, manifest = book) =>
    readCatalog({ books: [], wanted: id, partial: { book: manifest, have } })
  catalog.updateSource('a', partial('10'))
  const offline = () => catalog.rows({ ...filters, view: 'offline' }, connected).length
  assert.equal(offline(), 1)
  catalog.updateSource('b', partial('01', { ...book, parts: ['0'.repeat(64), book.parts[1]] }))
  assert.equal(offline(), 1)
  catalog.updateSource('b', partial('01'))
  assert.equal(offline(), 0)
  const [row] = catalog.rows(filters, connected)
  assert.equal(row.partialCount, 2)
  assert.equal(row.leech, 2)
  assert.equal(row.seed, 0)
  catalog.updateSource('a', null)
  assert.equal(offline(), 1)
})

test('catalog queries combine date, format, genre and source state without a browser', () => {
  const catalog = new Catalog()
  const other = { ...book, id: 'a'.repeat(64), name: 'Notes.md', published: '' }
  catalog.updateSource('a', readCatalog({ books: [other, book] }))
  catalog.updateSource('b', readCatalog({ books: [other] }))
  const names = (params) => catalog.rows({ ...filters, ...params }, connected).map((b) => b.name)
  assert.deepEqual(names({}), [book.name, other.name])
  assert.deepEqual(
    names({
      view: 'rare',
      query: 'stor',
      genre: book.genre,
      format: 'TXT',
      release: 'range',
      from: book.published,
      until: book.published,
    }),
    [book.name],
  )
  assert.deepEqual(names({ view: 'hot', release: 'unknown' }), [other.name])
  assert.deepEqual(names({ view: 'local' }), [])
})

test('a paginated host cannot consume the WebRTC discovery budget', () => {
  const catalog = new Catalog()
  const books = new Map()
  for (let i = 0; i < 600; i++) {
    const key = i.toString(16).padStart(64, '0')
    books.set(key, { ...book, id: key })
  }
  catalog.updateSource('host:local', { origin: 'http://localhost', books })
  catalog.updateSource('peer:a', readCatalog({ books: [book] }))
  assert.equal(catalog.books.size, 601)
  catalog.updateSource('host:local', null)
  assert.deepEqual([...catalog.books.keys()], [id])
})

test('sort by display title and find the same book by title or original filename', () => {
  const catalog = new Catalog()
  const a = { ...book, name: 'z.pdf', title: 'Apple' }
  const b = { ...book, id: 'c'.repeat(64), name: 'b.pdf' }
  catalog.updateSource('peer', {
    books: new Map([
      [a.id, a],
      [b.id, b],
    ]),
  })
  const names = (query) =>
    catalog.rows({ ...filters, query, sort: 'name', direction: 1 }, connected).map((b) => b.name)
  assert.deepEqual(names(''), ['z.pdf', 'b.pdf'])
  assert.deepEqual(names('apple'), ['z.pdf'])
  assert.deepEqual(names('z.pdf'), ['z.pdf'])
})

test('title-only rescans update search without changing a local copy', () => {
  const catalog = new Catalog()
  const publish = (title) =>
    catalog.updateSource('host', {
      origin: 'https://books.invalid',
      books: new Map([[id, { ...book, title }]]),
    })
  publish('First')
  publish('First')
  publish('Second')
  assert.equal(catalog.rows({ ...filters, query: 'second' }, connected).length, 1)
  publish(undefined)
  assert.equal(catalog.rows({ ...filters, query: 'second' }, connected).length, 0)
  catalog.addVerified({ ...book, title: 'Mine' }, file)
  publish('Third')
  assert.equal(catalog.books.get(id).title, 'Mine')
})

test('live summaries past 500 remain searchable and downloadable, only offline history is pruned', async () => {
  const catalog = new Catalog()
  for (let i = 0; i < 11; i++) {
    const books = Array.from({ length: 50 }, (_, j) => ({
      ...book,
      id: (i * 50 + j).toString(16).padStart(64, '0'),
    }))
    if (i === 10) books[0] = { ...book, name: 'orchard.txt' }
    catalog.updateSource('peer:' + i, readCatalog({ books }))
  }
  assert.equal(catalog.books.size, 550)
  const [match] = catalog.rows({ ...filters, query: 'orchard' }, connected)
  assert.equal(match.id, book.id)
  assert(match.available)
  for (let i = 0; i < 11; i++) catalog.updateSource('peer:' + i, null)
  assert.equal(catalog.books.size, 500)
})

test('match terms across public edition fields without treating file hashes as text', () => {
  const catalog = new Catalog()
  const id = 'a'.repeat(64)
  const entry = {
    ...book,
    id,
    title: 'Truyện Kiều',
    edition: { author: 'Nguyễn Du', year: 2021, publisher: 'Đông', isbn: '9780306406157' },
  }
  catalog.updateSource('peer', { books: new Map([[id, entry]]) })
  const count = (query) => catalog.rows({ ...filters, query }, connected).length
  assert.equal(count('kieu 2021 nguyễn dong'), 1)
  assert.equal(count('0-306-40615-2'), 1)
  assert.equal(count(id), 1)
  assert.equal(count('kieu aaa'), 0)
  assert.equal(count('kieu 2022'), 0)
})

test('ordering and short Vietnamese queries are independent of source arrival', () => {
  const items = ['Đảo 10', 'Đảo 2', 'Đảo 2', 'Mai'].map((title, i) => ({
    ...book,
    title,
    id: ['a', 'b', 'c', 'd'][i].repeat(64),
    published: i === 3 ? '' : '2024-02-29',
    edition: { author: i === 3 ? 'An' : 'Nguyễn Hà' },
  }))
  for (const input of [items, [...items].reverse()]) {
    const catalog = new Catalog()
    for (const item of input) catalog.addVerified(item, file)
    const keys = (params) =>
      catalog
        .rows({ ...filters, ...params }, connected)
        .map((x) => x.id[0])
        .join('')
    assert.equal(keys({ query: 'dao nguyen', sort: 'name', direction: 1 }), 'bca')
    assert.equal(keys({ query: 'Đảo Hà'.normalize('NFD') }), 'bca')
    assert.equal(keys({ query: 'ca' }), '')
    assert.equal(keys({ query: 'cccccccc' }), 'c')
    assert.equal(keys({ release: 'any', direction: 1 }), 'bcad')
    assert.equal(keys({ release: 'unknown', sort: 'size' }), 'd')
  }
})

test('metadata stays attributable to one listing when another renames or withdraws', () => {
  const c = new Catalog()
  const first = { ...book, title: 'Dế Mèn' }
  const other = { ...book, name: 'Notes.txt', title: 'Different', edition: { author: 'Second' } }
  const post = (key, item) => c.updateSource(key, item ? { books: new Map([[id, item]]) } : null)
  post('a', first)
  post('b', other)
  assert.equal(first.edition, undefined)
  assert.equal(c.books.get(id).title, 'Dế Mèn')
  assert.equal(c.provenance(id), 'different')
  post('a', null)
  assert.equal(c.books.get(id).title, 'Different')
  assert.equal(c.provenance(id), 'source')
  post('b', null)
  assert.equal(c.provenance(id), 'offline')
  c.addVerified(first, file)
  post('b', other)
  assert.equal(c.provenance(id), 'localDifferent')
  assert.equal(c.books.get(id).title, 'Dế Mèn')
})

const listing = (entries, options = {}) => ({
  ...options,
  books: new Map(entries.map((b) => [b.id, b])),
})
const volume = {
  ...book,
  title: 'Cây cam',
  edition: { author: 'Diệp', year: 2020, isbn: '9780306406157' },
}
const claim = {
  ...book,
  name: 'Ocean.txt',
  title: 'Biển',
  edition: { author: 'Vân', year: 2024, isbn: '9780140328721' },
}
const matches = (c, query) =>
  c.rows({ ...filters, query, sort: 'name', direction: 1 }, connected).map((b) => b.id)

test('one matching description does not let a later source silently replace the first', () => {
  const c = new Catalog()
  c.updateSource('one', listing([volume]))
  c.updateSource('two', listing([{ ...volume }]))
  c.updateSource('two', listing([claim]))
  assert.equal(c.books.get(id), volume)
  assert.equal(c.provenance(id), 'different')
  assert.deepEqual(matches(c, 'cay cam diep'), [id])
  assert.deepEqual(matches(c, 'cay cam van'), [])
  assert.deepEqual(matches(c, 'bien diep'), [])
  c.updateSource('one', null)
  assert.deepEqual(matches(c, 'bien van'), [id])
  assert.equal(c.provenance(id), 'source')
})
test('a search-only listing gives way to a live catalog and can return after withdrawal', () => {
  for (const kind of [
    { ephemeral: true },
    { rtcHost: 'r', searched: 'bien', ephemeral: true },
    { origin: 'https://fixture.invalid', searchOnly: true },
  ]) {
    for (const reverse of [false, true]) {
      const c = new Catalog()
      const pairs = [
        ['search', listing([claim], kind)],
        ['synced', listing([volume], { rtcHost: 's', ephemeral: true, synced: true })],
      ]
      for (const [k, v] of reverse ? pairs.reverse() : pairs) c.updateSource(k, v)
      assert.equal(c.books.get(id).title, volume.title)
      assert.deepEqual(matches(c, 'van'), [])
      assert.equal(c.provenance(id), 'different')
      c.updateSource('synced', null)
      assert.equal(c.provenance(id), 'search')
      assert.deepEqual(matches(c, '9780140328721'), [id])
      c.updateSource('search', null)
      assert.deepEqual(matches(c, ''), [])
    }
  }
})
test('local metadata, ordering and distinct editions survive a conflicting listing and its withdrawal', async () => {
  const c = new Catalog()
  const secondFile = new File(['different typesetting'], 'Print.txt')
  const second = {
    ...(await bookMeta(secondFile)),
    title: volume.title,
    edition: { ...volume.edition, year: 2023, isbn: '9780140328721' },
  }
  c.addVerified(volume, file)
  c.updateSource('peer', listing([claim, second]))
  const ids = [id, second.id].sort()
  assert.deepEqual(matches(c, 'cay diep'), ids)
  assert.deepEqual(matches(c, '0-306-40615-2'), [id])
  assert.deepEqual(matches(c, '9780140328721'), [second.id])
  assert.deepEqual(matches(c, 'cam van'), [])
  assert.equal(c.provenance(id), 'localDifferent')
  assert.equal(c.books.get(id), volume)
  assert.equal(c.local.get(id), file)
  assert.equal(c.seeds.size, 0)
  c.updateSource('peer', listing([second]))
  assert.equal(c.provenance(id), 'local')
  assert.deepEqual(matches(c, 'cay diep'), ids)
  c.updateSource('peer', listing([second, claim]))
  c.removeLocal(id)
  assert.equal(c.books.get(id), claim)
  assert.deepEqual(matches(c, 'bien'), [id])
  assert.deepEqual(matches(c, 'cam'), [second.id])
})

test('removing a local file retains eligible partial sources with their own descriptions', () => {
  const c = new Catalog()
  c.addVerified(volume, file)
  for (const have of ['10', '01'])
    c.updateSource(have, readCatalog({ books: [], wanted: id, partial: { book: claim, have } }))
  c.removeLocal(id)
  assert.deepEqual(matches(c, 'cam'), [])
  const [row] = c.rows({ ...filters, query: 'bien' }, connected)
  assert.equal(row.partialCount, 2)
  assert(row.available)
})
