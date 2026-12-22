import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkpointPiece } from '../apps/web/storage.js'
import { CHUNK } from '../apps/web/swarm.js'

test('a stalled checkpoint warns once, ignores late opens and permits the next download', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests = [],
    rows = []
  let warnings = 0
  const job = () => ({
    checkpoint: { started: 1, token: 'test' },
    bytes: new Uint8Array(CHUNK + 7),
    onStorageFailure: () => warnings++,
  })
  const old = globalThis.indexedDB
  t.after(() => {
    if (old) globalThis.indexedDB = old
    else delete globalThis.indexedDB
  })
  globalThis.indexedDB = {
    open() {
      const tx = {
        objectStore: () => ({
          put(row) {
            rows.push(row)
            return { result: row.id }
          },
        }),
      }
      const request = { result: { transaction: () => tx, close() {} } }
      requests.push(() => {
        request.onsuccess()
        tx.oncomplete()
      })
      return request
    },
  }
  const first = job()
  const pending = [checkpointPiece(first, 0), checkpointPiece(first, 1)]
  assert.equal(requests.length, 2)
  t.mock.timers.tick(5000)
  await Promise.all(pending)
  await checkpointPiece(first, 0)
  assert.equal(warnings, 1)
  assert.equal(requests.length, 2)
  for (const complete of requests) complete()
  assert.equal(rows.length, 0)
  const next = checkpointPiece(job(), 1)
  requests[2]()
  await next
  assert.equal(rows.length, 1)
  assert.equal(rows[0].bytes.length, 7)
})
