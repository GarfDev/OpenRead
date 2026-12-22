import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evaluate, template } from '../benchmarks/pilot.mjs'

function sample() {
  const plan = template()
  const hash = 'a'.repeat(64)
  plan.revision = 'b'.repeat(40)
  plan.attempts = Object.keys(plan.planned).map((scenario, i) => ({
    run: i + 1,
    scenario,
    reachable: scenario !== 'isolated',
    result: ['isolated', 'absent'].includes(scenario) ? 'miss' : 'verified',
    expected: hash,
    received: hash,
    searchMs: scenario === 'isolated' ? 10000 : 1500,
    controlBytes: 32500,
    groupBytes: 95000,
    partitionMs: 66000,
    withdrawalMs: 509,
    survivor: true,
  }))
  return plan
}
test('worksheet separates negative controls, counts timeouts and keeps external gates open', () => {
  const plan = sample()
  plan.planned.wake++
  plan.attempts.push({
    run: 9,
    scenario: 'wake',
    result: 'timeout',
    reachable: true,
    searchMs: 6000,
    controlBytes: 42000,
    groupBytes: 125000,
  })
  const r = evaluate(plan)
  assert.equal(r.all.n, 9)
  assert.equal(r.allReaders.n, 8)
  assert.equal(r.all.searchP95Ms, 10000)
  assert.deepEqual(r.reachable, {
    n: 7,
    verified: 6,
    miss: 0,
    failures: 1,
    searchP95Ms: 6000,
    readerP95Bytes: 42000,
    groupP95Bytes: 125000,
  })
  assert(r.gaps.some((g) => g.includes('95%')))
  assert(r.gaps.some((g) => g.includes('32 KiB')))
  assert(r.gaps.some((g) => g.includes('continu') || g.includes('30-day')))
  assert(r.pending.some((g) => g.includes('23 and 27')))
})
test('missing counters, omitted runs, an unexpired lease and a failed control remain gaps', () => {
  const plan = sample()
  plan.attempts[0].controlBytes = null
  plan.attempts[5].partitionMs = 59999
  plan.attempts[6].result = 'error'
  plan.attempts.pop()
  const r = evaluate(plan)
  assert.equal(r.reachable.readerP95Bytes, null)
  for (const marker of ['counters', 'partition', 'negative control', 'absent'])
    assert(r.gaps.some((g) => g.includes(marker)))
})
test('a mismatched digest or duplicate run cannot enter the success count', () => {
  const plan = sample()
  plan.attempts[0].received = '0'.repeat(64)
  assert.throws(() => evaluate(plan), /digests/)
  plan.attempts[0] = plan.attempts[1]
  assert.throws(() => evaluate(plan), /repeated/)
})
test('even a fully populated worksheet requires review of provenance', () => {
  const plan = sample()
  plan.scope = 'field'
  for (const key of Object.keys(plan.evidence)) plan.evidence[key] = '1'.repeat(64)
  const r = evaluate(plan)
  assert.deepEqual(r.gaps, [])
  assert(r.pending.length > 0)
})
