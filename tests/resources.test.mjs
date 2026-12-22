import assert from 'node:assert/strict'
import { test } from 'node:test'
import { conserve } from '../apps/web/resources.js'

test('reduce local demand under pressure, restore it when signals clear', () => {
  assert.equal(conserve({}), false)
  for (const device of [
    { connection: { effectiveType: '3g' } },
    { connection: { saveData: true } },
    { deviceMemory: 2 },
    { hardwareConcurrency: 2 },
  ])
    assert(conserve(device))
  assert(conserve({}, { charging: false, level: 0.19 }))
  assert.equal(conserve({}, { charging: true, level: 0.19 }), false)
})
