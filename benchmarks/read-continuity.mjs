// Read-only. A truncated run, clock jump or late tick cannot establish continuity.
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
const path = process.argv[2]
assert((await stat(path)).size <= 5 * 1024 * 1024)
const rows = (await readFile(path, 'utf8')).trim().split('\n').map(JSON.parse)
const [first, sample] = rows,
  last = rows.at(-1)
assert.equal(first.status, 'start')
assert(sample?.status === 'sample')
const maxGap = first.period + Math.max(2000, first.period / 4)
let previous = first,
  samples = 0
for (const [n, row] of rows.entries()) {
  assert.equal(row.seq, n)
  const delta = Date.parse(row.at) - Date.parse(previous.at)
  assert(delta >= 0 && delta <= maxGap && row.elapsed >= previous.elapsed)
  assert(Math.abs(Date.parse(row.at) - Date.parse(first.at) - row.elapsed + first.elapsed) < 2000)
  if (row.status === 'sample') {
    assert(
      row.verified === sample.verified &&
        row.isolated === 0 &&
        row.lost === [50, 70, 90][samples++ % 3],
    )
  } else assert(row === first || row === last)
  previous = row
}
const span = Date.parse(last.at) - Date.parse(first.at)
if (last.status === 'complete')
  assert(span >= first.duration - 1000 && last.elapsed >= first.duration && samples >= 3)
const state =
  last.status === 'sample'
    ? Date.now() - Date.parse(last.at) > maxGap
      ? 'stale'
      : 'incomplete'
    : last.status
console.log(
  JSON.stringify({
    state,
    samples,
    mode: first.mode,
    first: first.at,
    last: last.at,
    spanMs: span,
    expired: rows.some((r) => r.expired),
  }),
)
if (state !== 'complete') process.exitCode = 2
