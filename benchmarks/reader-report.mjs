// Read saved autonomous-test output without rerunning Chrome or dropping misses.
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

for (const path of process.argv.slice(2)) {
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
assert(process.argv.length > 2, 'pass one or more autonomous-test logs')
