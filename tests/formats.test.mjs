import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CHUNK,
  MAX_FILE_BYTES,
  MAX_CATALOG_BYTES,
  formats,
  goodFile,
  bookMeta,
  readCatalog,
  snapshot,
} from '../apps/web/swarm.js'
test('all 14 advertised extensions are case insensitive, unsafe filenames still fail', () => {
  assert.equal(new Set(formats).size, 14)
  for (const ext of formats) {
    for (const spelling of [ext, ext.toLowerCase()])
      assert(goodFile({ name: 'sample.' + spelling, size: 7 }))
  }
  for (const name of [
    'x.html',
    '../a.epub',
    'x.pdf.exe',
    'foo.cbz/ab.txt',
    'x.js',
    'x.pdf\n',
    'file.docm',
  ])
    assert(!goodFile({ name, size: 2 }))
})
test('classics stay visible to older peers and legacy partial catalogs remain readable', async () => {
  const classic = await bookMeta(new File(['book'], 'classic.txt'))
  const extra = await bookMeta(new File(['other'], 'modern.md'))
  const wire = snapshot([classic, extra], '')
  assert.deepEqual(wire.books, [classic])
  assert.equal(readCatalog(wire).books.size, 2)
  const active = snapshot([classic], extra.id, { book: extra, have: '1' })
  assert.equal(active.partial, undefined)
  assert.equal(active.extraPartial, undefined)
  const legacy = {
    ...active,
    extraPartial: { book: extra, have: '1' },
    extra: [{ ...extra, name: 'old.cbr' }],
  }
  assert.equal(readCatalog(legacy).partial.book.id, extra.id)
  assert.equal(readCatalog(legacy).books.size, 1)
  assert.equal(readCatalog({ ...wire, extra: [classic] }), null)
})

test('the 250 MiB limit fits 1,000 hashes per book and 50 books per catalog', () => {
  const max = 250 * 1024 * 1024
  assert.equal(MAX_FILE_BYTES, max)
  assert.equal(max / CHUNK, 1000)
  assert(goodFile({ name: 'scan.pdf', size: max }))
  assert(!goodFile({ name: 'scan.pdf', size: max + 1 }))
  const books = Array.from({ length: 50 }, (_, n) => ({
    name: '冊'.repeat(180) + '.pdf',
    id: n.toString(16).padStart(64, '0'),
    size: max,
    parts: Array(1000).fill('a'.repeat(64)),
  }))
  const wire = snapshot(books, '')
  assert.equal(readCatalog(wire).books.size, 50)
  assert(Buffer.byteLength(JSON.stringify(wire)) <= MAX_CATALOG_BYTES)
})
