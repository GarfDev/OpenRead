import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formats, goodFile, bookMeta, readCatalog, snapshot } from '../swarm.js'
test('all 16 advertised extensions are case insensitive, unsafe filenames still fail', () => {
  assert.equal(new Set(formats).size, 16)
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
test('classics stay visible to older peers and new types support partial redistribution', async () => {
  const classic = await bookMeta(new File(['book'], 'classic.txt'))
  const extra = await bookMeta(new File(['other'], 'modern.fb2'))
  const wire = snapshot([classic, extra], '', null)
  assert.deepEqual(wire.books, [classic])
  assert.equal(readCatalog(wire).books.size, 2)
  const active = snapshot([classic], extra.id, { book: extra, have: '1' })
  assert.equal(active.partial, undefined)
  assert.equal(readCatalog(active).partial.book.id, extra.id)
  assert.equal(readCatalog({ ...wire, extra: [classic] }), null)
})
