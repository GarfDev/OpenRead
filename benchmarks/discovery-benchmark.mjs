// Run each size in a fresh process for independent peak RSS measurements:
// for n in 10000 100000 1000000; do node benchmarks/discovery-benchmark.mjs "$n"; done
// One synthetic host. Includes page generation and rtcCatalog throttling, no network or DOM.
import assert from 'node:assert/strict'
import { Catalog } from '../apps/web/catalog.js'
import { rtcCatalog } from '../apps/web/rtc-hosts.js'
import { MAX_BOOKS } from '../apps/web/swarm.js'

const count = Number(process.argv[2] ?? 10000)
assert(Number.isSafeInteger(count) && count >= 1 && count <= 1000000)
const revision = 'f'.repeat(64)
const pages = Math.ceil(count / MAX_BOOKS)
let calls = 0
let bytes = 0
function reply(op, { page }) {
  assert.equal(op, 'catalog')
  assert.equal(page, calls++)
  const first = page * MAX_BOOKS
  const books = []
  for (let i = first; i < Math.min(first + MAX_BOOKS, count); i++) {
    books.push({
      name: 'Book ' + String(i).padStart(7, '0') + ' - Selected essays.pdf',
      id: i.toString(16).padStart(64, '0'),
      size: 10485760,
    })
  }
  const data = Buffer.from(JSON.stringify({ version: 2, books, revision, page, pages }))
  bytes += data.length
  return data
}

const start = performance.now()
const books = await rtcCatalog(reply, revision, () => {})
const syncMs = performance.now() - start
const result = { count, calls, bytes, syncMs, synced: books?.size ?? 0 }
if (books) {
  assert.equal(calls, pages)
  assert.equal(books.size, count)
  const catalog = new Catalog()
  const filters = { view: 'all', sort: 'name', direction: 1, language: 'en' }
  const session = { connected: true }
  const before = performance.now()
  catalog.updateSource('rtc:test', { rtcHost: revision, ephemeral: true, books })
  assert.equal(catalog.rows(filters, session).length, count)
  result.firstRowsMs = performance.now() - before
  const timings = []
  for (let i = 0; i < 100; i++) {
    filters.query = i % 2 ? 'book ' + String((i * 4759) % count).padStart(7, '0') : 'book'
    const t = performance.now()
    const rows = catalog.rows(filters, session)
    timings.push(performance.now() - t)
    assert.equal(rows.length, i % 2 ? 1 : count)
  }
  timings.sort((a, b) => a - b)
  result.filterP50Ms = timings[49]
  result.filterP95Ms = timings[94]
}
const { maxRSS, userCPUTime, systemCPUTime } = process.resourceUsage()
console.log({ ...result, peakRSSMiB: maxRSS / 1024, cpuMs: (userCPUTime + systemCPUTime) / 1000 })
