import test from 'node:test'
import assert from 'node:assert/strict'
import { streamCatalog } from '../apps/web/stream.js'

const rev = 'a'.repeat(64)
const book = (i) => ({
  name: 'Tiếng Việt ' + i + '.txt',
  size: 10,
  id: i.toString(16).padStart(64, '0'),
})
const page = (i) => ({
  page: i,
  pages: 3,
  version: 2,
  revision: rev,
  books: Array.from({ length: 50 }, (_, j) => book(50 * i + j)),
})
function response(pages) {
  const bytes = new TextEncoder().encode(pages.map((x) => JSON.stringify(x) + '\n').join(''))
  return new Response(
    new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += 151) c.enqueue(bytes.slice(i, i + 151))
        c.close()
      },
    }),
  )
}
test('reads all 150 listings over split UTF-8 response chunks', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => response([page(0), page(1), page(2)]))
  const result = await streamCatalog('https://example.org', new AbortController().signal, null)
  assert.equal(result.books.size, 150)
  assert.equal(result.next, result.pages)
  assert.equal(result.books.get(book(149).id).name, book(149).name)
})
test('rejects partial, duplicate, out-of-order and mixed revisions', async (t) => {
  for (const pages of [
    [page(0)],
    [page(1), page(2)],
    [page(0), { ...page(1), revision: 'b'.repeat(64) }, page(2)],
    [page(0), { ...page(1), books: [book(0)] }, page(2)],
    [page(0), { ...page(1), books: [] }, page(2)],
  ]) {
    t.mock.method(globalThis, 'fetch', async () => response(pages))
    await assert.rejects(streamCatalog('https://example.org', new AbortController().signal, null))
    t.mock.restoreAll()
  }
})
