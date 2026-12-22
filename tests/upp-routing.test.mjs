import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { check, exercises } from '../protocol/check.mjs'
import { assignments, packMask } from '../apps/web/peer-index.js'
import { textSlot } from '../apps/web/text-index.js'
import { foldSearch } from '../apps/web/library.js'

test('portable UPP exercise agrees with web shards, coverage and normalization', () => {
  const input = exercises()
  const ownership = assignments(input.holders, (id) => input.reduced.includes(id))
  const bytes = new Uint8Array(1024)
  for (const [index, value] of input.counters) bytes[index] = value
  const report = {
    operations: input.offers.map(({ upp, textSearch }) => [
      upp === 1 ? 'lookup' : 'find',
      upp === 1 ? 'lookup' : textSearch === 1 ? 'search2' : 'search',
    ]),
    folded: foldSearch(input.title),
    slots: input.slots.map(([gram, id]) => textSlot(gram, id)),
    masks: [...ownership.values()],
    packed: Buffer.from(packMask(bytes)).toString('hex'),
    sha256: createHash('sha256').update('abc').digest('hex'),
  }
  check(report)
  assert.throws(() => check({ ...report, masks: report.masks.slice(1) }), assert.AssertionError)
})
