// Local, synthetic and socket-free. Each run owns a new append-only journal.
import assert from 'node:assert/strict'
import { open, access } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { bookMeta, CHUNK, makeTransfer, MissingPiecesError, receive } from '../apps/web/swarm.js'
import { createProviderSigner, readProvider } from '../apps/web/provider-records.js'
import { matchesBook } from '../apps/web/library.js'

const [journal, mode] = process.argv.slice(2)
const plans = { smoke: [3, 1], local: [3600, 120], month: [30 * 86400, 300] }
assert(
  journal && Object.hasOwn(plans, mode),
  'usage: node benchmarks/continuity.mjs NEW.jsonl smoke|local|month',
)
const [duration, period] = plans[mode].map((s) => s * 1000)
const bytes = Buffer.alloc(2 * CHUNK + 37, 'Synthetic library. ')
const book = {
  ...(await bookMeta(new File([bytes], 'continuity.txt'))),
  title: 'Vườn Độc Lập',
  edition: { language: 'vi', isbn: '9780306406157' },
}
const origin = createProviderSigner('0'.repeat(20))
const old = origin.sign(book.id, true)
origin.close()
const nodes = Array.from({ length: 100 }, (_, n) => String(n).padStart(20, '0'))
const signers = nodes.slice(-3).map(createProviderSigner)
const start = Date.now(),
  mono = performance.now()
let last = start,
  seq = 0,
  stopping = false
const log = await open(journal, 'wx', 0o600)
async function record(status, data = {}) {
  const line = JSON.stringify({
    seq: seq++,
    at: new Date().toISOString(),
    elapsed: Math.round(performance.now() - mono),
    status,
    ...data,
  })
  assert((await log.stat()).size + line.length + 1 < 5 * 1024 * 1024)
  await log.appendFile(line + '\n')
  await log.sync()
  if (status !== 'sample' || mode === 'smoke') console.log(line)
}
async function sample(lost) {
  const live = nodes.slice(lost)
  const peers = new Map()
  // Only three consenting survivors hold data. The first half of the residual partition has none.
  for (const id of live.slice(0, -3)) peers.set(id, { books: new Map() })
  const read = () => receive(makeTransfer(book, false), { peers, progress() {} })
  await assert.rejects(read(), MissingPiecesError)
  const healed = performance.now()
  for (const [i, signer] of signers.entries()) {
    const row = readProvider(signer.sign(book.id, true))
    assert(row.available && row.peerId === live.at(i - 3) && row.digest === book.id)
    peers.set(row.peerId, {
      books: new Map([[book.id, book]]),
      request: async (_, index) => bytes.subarray(index * CHUNK, (index + 1) * CHUNK),
    })
  }
  assert(matchesBook(book, 'vuon doc lap') && matchesBook(book, '0-306-40615-2'))
  const result = await read()
  assert.equal(result.count, 3)
  assert.equal(peers.size, 100 - lost)
  return {
    lost,
    live: live.length,
    sources: result.sources,
    isolated: 0,
    verified: book.id,
    healMs: +(performance.now() - healed).toFixed(3),
  }
}
let wake
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    stopping = true
    wake?.abort()
  })
try {
  await record('start', {
    mode,
    period,
    duration,
    deadline: new Date(start + duration).toISOString(),
    pid: process.pid,
  })
  for (;;) {
    const time = Date.now(),
      gap = time - last,
      elapsed = performance.now() - mono
    if (
      stopping ||
      (await access(journal + '.stop').then(
        () => true,
        (e) => {
          if (e.code !== 'ENOENT') throw e
          return false
        },
      ))
    ) {
      await record('stopped')
      break
    }
    assert(
      gap >= 0 &&
        gap <= period + Math.max(2000, period / 4) &&
        Math.abs(time - start - elapsed) < 2000,
      'discontinuity',
    )
    last = time
    const rss = process.memoryUsage.rss()
    assert(rss < 160 * 1024 ** 2, 'memory limit')
    const before = process.cpuUsage()
    const sampleData = await sample([50, 70, 90][(seq - 1) % 3])
    const cpu = process.cpuUsage(before)
    assert(cpu.user + cpu.system < 500000, 'CPU limit')
    const expired = Date.now() >= (old.created_at + 60) * 1000
    if (expired) assert.equal(readProvider(old), null)
    await record('sample', { ...sampleData, gap, rss, cpuUs: cpu.user + cpu.system, expired })
    if (elapsed >= duration && time - start >= duration) {
      await record('complete')
      break
    }
    wake = new AbortController()
    if (!stopping)
      await delay(period, undefined, { signal: wake.signal }).catch((e) => {
        if (!stopping) throw e
      })
  }
} catch (e) {
  await record('interrupted', { reason: e.message.slice(0, 140) })
  throw e
} finally {
  for (const signer of signers) signer.close()
  await log.close()
}
