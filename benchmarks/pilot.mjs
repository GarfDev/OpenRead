// Offline aggregate worksheet. No network, device identifiers or study journal access.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const receipts = {
  consent: 'scope, consent, retention, budgets and stop procedure',
  wake: '09 physical suspend and change of network',
  corpus: '15 multilingual corpus, recall baseline and multiple networks',
  operators: '21 distinct volunteer operators and permitted copies',
  metadata: '25 attribution, conflicting listings and provenance limits',
  resources: '30 CPU, RSS, descriptors, storage, bandwidth and battery readings',
  routes: '32 NAT, CGNAT, cellular and isolated control',
  outside: '39 external authorship, revision and conformance transcript',
  devices: '40 physical devices and networks',
  continuity: '41 contemporaneous 30-day journals and gap analysis',
  loss: '42 departure counts and verified transfers',
  founder: '43 original infrastructure absent at new entry',
  partition: '44 withdrawal and surviving copy across expiry',
}
const scenarios = [
  'wake',
  'loss50',
  'loss70',
  'loss90',
  'founder',
  'partition',
  'isolated',
  'absent',
]
export function template() {
  return {
    version: 1,
    scope: 'local',
    revision: null,
    evidence: Object.fromEntries(Object.keys(receipts).map((k) => [k, null])),
    planned: Object.fromEntries(scenarios.map((k) => [k, 1])),
    attempts: [],
  }
}

function summarize(rows) {
  function p95(key) {
    if (!rows.length || rows.some((r) => !Number.isSafeInteger(r[key]) || r[key] < 0)) return null
    const values = rows.map((r) => r[key]).sort((a, b) => a - b)
    return values[Math.ceil(0.95 * values.length) - 1]
  }
  const verified = rows.filter((r) => r.result === 'verified').length
  return {
    n: rows.length,
    verified,
    miss: rows.filter((r) => r.result === 'miss').length,
    failures: rows.filter((r) => r.result === 'error' || r.result === 'timeout').length,
    searchP95Ms: p95('searchMs'),
    readerP95Bytes: p95('controlBytes'),
    groupP95Bytes: p95('groupBytes'),
  }
}

export function evaluate(plan) {
  if (
    plan.version !== 1 ||
    !['local', 'field'].includes(plan.scope) ||
    !Array.isArray(plan.attempts)
  )
    throw Error('Unknown worksheet format')
  const gaps = []
  if (plan.scope !== 'field') gaps.push('Local observations only')
  if (!/^[a-f0-9]{40}$/.test(plan.revision)) gaps.push('Missing full Git revision')
  for (const [key, label] of Object.entries(receipts))
    if (!/^[a-f0-9]{64}$/.test(plan.evidence?.[key]))
      gaps.push('Missing receipt digest for ' + label)
  const ids = new Set()
  const rows = plan.attempts
  for (const r of rows) {
    if (
      !Number.isSafeInteger(r.run) ||
      r.run < 1 ||
      ids.has(r.run) ||
      !scenarios.includes(r.scenario) ||
      !['verified', 'miss', 'timeout', 'error'].includes(r.result) ||
      typeof r.reachable !== 'boolean'
    )
      throw Error('Invalid or repeated run')
    ids.add(r.run)
    if (
      r.result === 'verified' &&
      (!r.reachable || !/^[a-f0-9]{64}$/.test(r.expected) || r.expected !== r.received)
    )
      throw Error('Verified run needs a route and matching file digests')
    if (r.scenario === 'isolated' && r.reachable) throw Error('Isolated run has a route')
    if (['absent', 'isolated'].includes(r.scenario) && r.result !== 'miss')
      gaps.push('Failed negative control ' + r.run)
    if (
      r.scenario === 'partition' &&
      !(
        Number.isSafeInteger(r.partitionMs) &&
        r.partitionMs > 60000 &&
        Number.isSafeInteger(r.withdrawalMs) &&
        r.withdrawalMs >= 0 &&
        r.survivor === true &&
        r.result === 'verified'
      )
    )
      gaps.push('Missing partition or convergence evidence ' + r.run)
  }
  const groups = {}
  for (const key of scenarios) {
    const n = plan.planned?.[key]
    const runs = rows.filter((r) => r.scenario === key)
    groups[key] = summarize(runs)
    if (key !== 'absent' && key !== 'isolated' && !groups[key].verified)
      gaps.push('No verified transfer for ' + key)
    if (key === 'absent' && !runs.some((r) => r.reachable && r.result === 'miss'))
      gaps.push('Missing reachable absence control')
    if (!Number.isSafeInteger(n) || n < 1 || groups[key].n !== n)
      gaps.push('Planned count mismatch for ' + key)
  }
  const all = summarize(rows)
  const readers = rows.filter((r) => r.scenario !== 'absent')
  const reachable = summarize(readers.filter((r) => r.reachable))
  if (!reachable.n || reachable.verified < 0.95 * reachable.n)
    gaps.push('Reachable success below 95% or missing')
  if (
    [all, reachable].some(
      (g) => g.readerP95Bytes === null || g.groupP95Bytes === null || g.searchP95Ms === null,
    )
  )
    gaps.push('Incomplete timings or byte counters')
  if (reachable.readerP95Bytes > 32768) gaps.push('Reachable control above 32 KiB')
  if (reachable.searchP95Ms >= 2000 || groups.absent.searchP95Ms >= 2000)
    gaps.push('Search p95 at least 2 s')
  return {
    scope: plan.scope,
    revision: plan.revision,
    all,
    allReaders: summarize(readers),
    reachable,
    groups,
    gaps,
    pending: [
      '23 and 27 remain on hold',
      'Manual review of receipts, independence, consent and continuity required',
    ],
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = process.argv[2]
  if (!input) throw Error('Use --template or a worksheet JSON file')
  const report =
    input === '--template' ? template() : evaluate(JSON.parse(readFileSync(input, 'utf8')))
  console.log(JSON.stringify(report, null, 2))
  if (report.gaps?.length) process.exitCode = 2
}
