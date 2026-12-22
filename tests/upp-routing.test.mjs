import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { check, exercises } from '../protocol/check.mjs'
import { assignments, packMask } from '../apps/web/peer-index.js'
import { textSlot } from '../apps/web/text-index.js'
import { foldSearch } from '../apps/web/library.js'
import { readFileSync } from 'node:fs'
import { pickPiece, pieceSlots } from '../apps/web/swarm.js'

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

test('shared piece scheduling agrees with portable allocation examples', () => {
  const cases = JSON.parse(
    readFileSync(new URL('../protocol/vectors/allocation.json', import.meta.url)),
  )
  for (const { offers, busy, eligible, pick } of cases) {
    const peers = new Map(offers.map((offer, i) => [i, { pieceSlots: pieceSlots(offer) }]))
    const masks = new Map(eligible.map((ok, i) => [i, ok ? '1' : '0']))
    const pending = new Map()
    busy.forEach((n, i) => {
      for (let j = 0; j < n; ++j) pending.set(pending.size + 1, i)
    })
    const choice = pickPiece(masks, [false], pending, new Set(), undefined, undefined, peers)
    assert.equal(choice?.pid ?? null, pick)
  }
})
