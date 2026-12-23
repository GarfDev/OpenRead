// Read saved autonomous-test output without rerunning Chrome or dropping misses.
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const pool = process.argv[2] === '--pool'
const paths = process.argv.slice(pool ? 3 : 2)
assert(paths.length && new Set(paths).size === paths.length, 'pass distinct autonomous-test logs')
const combined = []
const gross = []
let fixture
for (const path of paths) {
  const log = (await readFile(path, 'utf8'))
    .split('\n')
    .filter((s) => s.startsWith('{'))
    .map(JSON.parse)
  const meta = log.find((r) => r.digest)
  const end = log.find((r) => r.after)
  assert(
    meta && end.off && end.after === (meta.survivors ?? meta.half) && !end.errors.length,
    'incomplete trial',
  )
  const observations = log.filter((r) => r.job)
  assert.equal(observations.length, end.after - 3)
  assert.equal(new Set(observations.map((r) => r.job.i)).size, observations.length)
  const jobs = observations.map(({ job, received, sent, pcs, pairs }) => {
    const payload = job.verified ? meta.bytes : 0
    assert.equal(job.control, job.udp + job.ws - payload)
    assert(Number.isFinite(job.searchEndMs) && Number.isFinite(job.endMs))
    return {
      ...job,
      app: received + sent - payload,
      otherUDP: job.udp - received - sent,
      pcs,
      pairs,
    }
  })
  const reachable = jobs.filter((r) => r.reachable)
  assert.equal(reachable.length, jobs.length - 1)
  assert(!jobs.some((r) => !r.reachable && r.verified))
  function report(samples, summary) {
    const rank = (key) =>
      [...samples].sort((a, b) => a[key] - b[key])[Math.ceil(samples.length * 0.95) - 1]
    const { i, control, app, ws, otherUDP, pcs, pairs } = rank('control')
    const search = rank('searchEndMs').searchEndMs
    const verified = samples.filter((r) => r.verified).length
    assert.equal(verified, summary.verified)
    assert.equal(control, summary.controlP95)
    assert.equal(search, summary.searchEndP95)
    return {
      n: samples.length,
      verified,
      misses: samples.length - verified,
      within: samples.filter((r) => r.control <= 32768).length,
      search,
      finish: rank('endMs').endMs,
      reader: { i, control, ws, app, otherUDP, pcs, pairs },
      wholeWindow: rank('windowControl').windowControl,
    }
  }
  if (pool) {
    const key = JSON.stringify(meta)
    fixture ??= key
    assert.equal(key, fixture, 'pool only runs of the same fixture, browser and builds')
    assert(log.some((row) => row.orphan && row.excluded) && log.some((row) => row.idleVisible))
    const start = log.find((row) => row.before)
    gross.push([start.ws + start.udp, end.ws + end.udp])
    combined.push(...jobs)
    continue
  }
  console.log(
    JSON.stringify({
      digest: meta.digest,
      legacy: meta.legacy,
      count: meta.count,
      survivors: end.after,
      healing: log.find((r) => r.healed),
      reachable: report(reachable, end.reachable),
      all: report(jobs, end.all),
      isolated: end.isolated,
      id: meta.id,
    }),
  )
}
// Pool individual requests across runs, never percentiles of percentiles.
if (pool) {
  const group = (rows) => {
    if (!rows.length) return
    const verified = rows.filter((row) => row.verified)
    const p95 = (key, items = rows) =>
      items.map((row) => row[key]).sort((a, b) => a - b)[Math.ceil(0.95 * items.length) - 1] ?? null
    return {
      n: rows.length,
      verified: verified.length,
      misses: rows.length - verified.length,
      within: verified.filter((row) => row.control <= 32768).length,
      extraPairs: rows.filter((row) => row.pairs > 1).length,
      searchMs: p95('searchEndMs'),
      shaMs: p95('verifiedMs', verified),
      endMs: p95('endMs'),
      reader: p95('control'),
      window: p95('windowControl'),
      totalReader: rows.reduce((n, row) => n + row.control, 0),
      totalWindow: rows.reduce((n, row) => n + row.windowControl, 0),
    }
  }
  const reachable = combined.filter((row) => row.reachable)
  console.log(
    JSON.stringify({
      fixture: JSON.parse(fixture),
      gross,
      reachable: group(reachable),
      current: group(reachable.filter((row) => !row.legacy)),
      legacy: group(reachable.filter((row) => row.legacy)),
      isolated: group(combined.filter((row) => !row.reachable)),
      all: group(combined),
    }),
  )
}
