import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { reconcile } from './mirror.mjs'

const vector = JSON.parse(
  readFileSync(
    process.argv[2] || new URL('../../protocol/vectors/index-pages.json', import.meta.url),
  ),
)
test('one page, insertion and removal keep the issuer and the unchanged proof', (t) => {
  const { at, peer, full, add, drop } = vector
  t.mock.timers.enable({ apis: ['Date'], now: at * 1000 })
  const snapshot = {
    indexPages: 1,
    providerKey: full[1].pubkey,
    providers: 1,
    volunteer: true,
    pageSource: true,
    items: [full[6][0][0]],
  }
  const one = reconcile(full, peer, snapshot)
  assert.equal(one.rows.length, 1)
  snapshot.items.push(add[6][0][0])
  const two = reconcile(add, peer, snapshot, one)
  assert.equal(two.rows.length, 2)
  snapshot.items.shift()
  const last = reconcile(drop, peer, snapshot, two)
  assert.deepEqual(last.rows, add[6])
})
