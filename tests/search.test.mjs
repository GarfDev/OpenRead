import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readSummaries, resolveManifest, sameContent, providers } from '../swarm.js'
import { Catalog } from '../catalog.js'
const id = 'a'.repeat(64)
const summary = { name: 'Test.pdf', size: 42, id }
const full = { ...summary, parts: ['b'.repeat(64)] }
const source = (manifest) => ({ books: readSummaries([summary]), manifest })
test('summaries are bounded, unique and cannot smuggle hashes or a destination', () => {
  for (const records of [
    [summary, summary],
    [{ ...summary, name: 'bad.exe' }],
    [{ ...summary, size: 0 }],
    Array(51).fill(summary),
    null,
  ])
    assert.equal(readSummaries(records), null)
  const safe = readSummaries([{ ...full, url: 'https://invalid.example' }]).get(id)
  assert.equal(safe.parts, undefined)
  assert.equal(safe.url, undefined)
  assert.equal(sameContent(safe, full), false)
})
test('manifest lookup retries invalid sources, pins the selected name and respects withdrawal', async () => {
  const { signal } = new AbortController()
  const peers = new Map([
    ['broken', source(async () => ({ ...full, size: 1 }))],
    ['good', source(async () => ({ ...full, name: 'Other.txt' }))],
  ])
  assert.deepEqual(await resolveManifest(summary, peers, signal), full)
  assert.equal(providers(peers, full).size, 2)
  peers.delete('good')
  await assert.rejects(resolveManifest(summary, peers, signal), /unavailable/)
  peers.set(
    'gone',
    source(async () => {
      peers.delete('gone')
      return full
    }),
  )
  await assert.rejects(resolveManifest(summary, peers, signal), /unavailable/)
  await assert.rejects(resolveManifest(summary, peers, AbortSignal.abort()), { name: 'AbortError' })
})
test('changing search retains the active source only within the same revision', () => {
  const catalog = new Catalog()
  const host = { origin: 'https://example.invalid', revision: 'a', ...source(async () => full) }
  catalog.updateSource('a', host)
  catalog.updateSource('a', { ...host, books: new Map() }, id)
  assert(catalog.hasFullSource(id))
  catalog.updateSource('a', { ...host, revision: 'b', books: new Map() }, id)
  assert(!catalog.hasFullSource(id))
})

test('title is bounded metadata and never replaces the pinned filename', async () => {
  const titled = { ...summary, title: 'Vườn cây' }
  const listing = readSummaries([titled]).get(id)
  assert.equal(listing.title, titled.title)
  const manifest = await resolveManifest(
    listing,
    new Map([['peer', source(async () => full)]]),
    new AbortController().signal,
  )
  assert.equal(manifest.name, summary.name)
  assert.equal(manifest.title, titled.title)
  for (const title of ['a'.repeat(161), 'x\u202Efdp', 'foo\nbar', 123, '  '])
    assert.equal(readSummaries([{ ...summary, title }]).get(id).title, undefined)
})
