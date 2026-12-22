import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hostBatch, parseHosts, hostOrigin } from '../apps/web/webseeds.js'
test('only explicit, credential-free HTTPS origins and loopback HTTP are accepted', () => {
  for (const value of [
    'file:///etc/',
    'http://host.example',
    'https://user:secret@host.example/',
    'https://host.example/path',
    'https://host.example/?token=1',
    'https://host.example/#secret',
    'javascript:alert(1)',
  ])
    assert.throws(() => hostOrigin(value))
  assert.deepEqual(
    parseHosts('https://Host.example/\nhttps://host.example http://127.0.0.1:7331'),
    ['https://host.example', 'http://127.0.0.1:7331'],
  )
  assert.throws(() =>
    parseHosts(Array.from({ length: 6 }, (_, i) => 'https://host' + i + '.example').join('\n')),
  )
  assert.deepEqual(parseHosts(''), [])
})

const revision = '1'.repeat(64)
function page(index, overrides = {}) {
  const id = index.toString(16).padStart(64, '0')
  const books = [{ name: 'Page.txt', id, size: 1, parts: [id] }]
  return Buffer.from(
    JSON.stringify({ version: 1, books, page: index, pages: 12, revision, ...overrides }),
  )
}

test('host pagination bounds automatic reads, continues explicitly and reuses unchanged snapshots', async () => {
  const first = await hostBatch(page)
  assert.equal(first.next, 10)
  assert.equal(first.books.size, 10)
  const all = await hostBatch(page, first, true)
  assert.equal(all.books.size, 12)
  assert.equal(all.next, 12)
  assert.equal(await hostBatch(page, all), all)
  const old = await hostBatch(() => Buffer.from('{"version":1,"books":[]}'))
  assert.equal(old.pages, 1)
})

test('do not mix changed revisions, repeated entries or invalid host pages', async () => {
  for (const override of [{ page: 0 }, { revision: 'f'.repeat(64) }, { pages: 1 }, { books: [] }]) {
    await assert.rejects(hostBatch((i) => page(i, i ? override : {})))
  }
  await assert.rejects(
    hostBatch((i) => page(0, { page: i })),
    /Duplicate/,
  )
  await assert.rejects(hostBatch(() => page(0, { pages: 1.5 })))
})
