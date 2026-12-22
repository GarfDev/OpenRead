import { test } from 'node:test'
import assert from 'node:assert/strict'
import { screen, BlockedFile } from '../apps/web/screen.js'
import {
  bookMeta,
  formats,
  goodFile,
  sha,
  makeTransfer,
  readCatalog,
  receive,
  acceptPiece,
} from '../apps/web/swarm.js'
import { epub, fixture, zip } from './fixtures/files.mjs'

test('every advertised format passes its own basic structure checks', async () => {
  for (const ext of formats) await screen('Example.' + ext, fixture(ext))
})
test('rejects disguised binaries, active documents and uninspectable formats', async () => {
  for (const name of ['fake.exe.pdf', 'a:book.txt', 'x.\u200btxt', 'a.cbr', 'a.kfx', '.hidden.md'])
    assert(!goodFile({ name, size: 5 }))
  for (const [name, body] of [
    ['book.pdf', 'MZ placeholder'],
    ['x.epub', 'plain bytes'],
    ['x.txt', Uint8Array.of(1, 0, 2)],
    ['x.md', '#!placeholder'],
    ['x.txt', '<html>example</html>'],
    ['x.rtf', '{\\rtf1 \\object}'],
    ['x.fb2', '<FictionBook><script/></FictionBook>'],
    ...['JavaScript', 'J#53', 'OpenAction', 'Launch', 'EmbeddedFile', 'Encrypt', 'ObjStm'].map(
      (action) => ['x.pdf', '%PDF-1.6\n/Catalog /' + action + '\n%%EOF'],
    ),
  ])
    await assert.rejects(bookMeta(new File([body], name)), BlockedFile)
})
test('archives reject active, encrypted, duplicate, oversized, malformed and unsafe entries', async () => {
  const wrongPath = zip(epub)
  wrongPath[30] ^= 1
  for (const bytes of [
    wrongPath,
    zip(epub, 1),
    zip(epub).subarray(0, -1),
    zip(epub.slice(1)),
    ...[
      ['../page.xhtml', 'test'],
      ['chapter.xhtml', '<script/>'],
      ['chapter.js', 'placeholder'],
      ['bin.exe', 'placeholder'],
      ['one.xhtml', 'twice'],
      ['huge.txt', 'a'.repeat(100000)],
      ['word/vbaProject.bin', 'placeholder'],
      ['a.xml', '<!ENTITY placeholder>'],
    ].map((item) => zip([...epub, item])),
  ])
    await assert.rejects(screen('a.epub', bytes), BlockedFile)
})
test('self-consistent remote hashes cannot bypass screening, even on full checkpoint restore', async () => {
  const bytes = Buffer.from('plain text in a fake document'),
    id = await sha(bytes)
  const book = { name: 'fake.pdf', size: bytes.length, id, parts: [id] }
  for (const resume of [false, true]) {
    const job = makeTransfer(book, true)
    if (resume) assert(await acceptPiece(job, 0, bytes))
    await assert.rejects(
      receive(job, {
        peers: new Map([['untrusted', readCatalog({ books: [book] })]]),
        request: async () => bytes,
        progress: () => {},
      }),
      BlockedFile,
    )
    assert(job.controller.signal.aborted)
  }
})
