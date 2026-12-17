import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formats, goodFile, bookMeta, readCatalog, snapshot } from '../swarm.js'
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
