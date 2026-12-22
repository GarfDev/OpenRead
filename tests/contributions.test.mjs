import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { authorizeUpload, readContribution, saveContribution } from '../apps/web/contributions.js'
import { CHUNK } from '../apps/web/swarm.js'

const MiB = 1024 * 1024
const limits = { enabled: true, space: MiB, rate: CHUNK, daily: MiB }
const now = Date.UTC(2026, 2, 1)

// One microtask per readwrite transaction, shared across independent module instances.
function setup(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const state = { rows: [], writes: 0 }
  const db = {
    close() {},
    transaction(name, mode) {
      assert.equal(name, 'budget')
      assert.equal(mode, 'readwrite')
      const tx = { objectStore: () => store }
      const read = {}
      const store = {
        getAll() {
          queueMicrotask(() => {
            read.result = structuredClone(state.rows)
            read.onsuccess()
            if (state.abort) tx.onabort()
            else {
              if (store.record) {
                state.rows = [store.record]
                state.writes++
                state.onCommit?.()
              }
              tx.oncomplete?.()
            }
          })
          return read
        },
        put(record) {
          store.record = structuredClone(record)
        },
      }
      return tx
    },
  }
  globalThis.indexedDB = {
    open() {
      const open = { result: db }
      queueMicrotask(() => {
        if (state.block) state.resume = () => open.onsuccess()
        else open.onsuccess()
      })
      return open
    },
  }
  t.after(() => delete globalThis.indexedDB)
  return state
}

test('off by default, disabled uploads do not write usage or disclose file metadata', async (t) => {
  const state = setup(t)
  const defaults = {
    enabled: false,
    space: 64 * MiB,
    rate: MiB,
    daily: 1024 * MiB,
    bytes: 0,
    day: '2026-03-01',
  }
  assert.deepEqual(await readContribution(), defaults)
  assert.deepEqual(await authorizeUpload(CHUNK), defaults)
  assert.equal(state.writes, 0)
  await saveContribution(limits)
  await authorizeUpload(7)
  await saveContribution({ ...limits, enabled: false })
  assert.equal((await authorizeUpload(CHUNK)).bytes, 7)
  assert.equal(state.writes, 3)
  assert.deepEqual(await saveContribution(limits), { ...limits, bytes: 7, day: defaults.day })
  assert.deepEqual(Object.keys(state.rows[0]).sort(), [
    'at',
    'bytes',
    'credit',
    'daily',
    'enabled',
    'rate',
    'space',
  ])
})

test('only integer byte sizes and settings within inclusive bounds', async (t) => {
  const state = setup(t)
  for (const size of [0, -1, 1.5, '1', NaN, CHUNK + 1]) await assert.rejects(authorizeUpload(size))
  const max = { enabled: true, space: 64 * MiB, rate: 64 * MiB, daily: 1048576 * MiB }
  for (const key of ['space', 'rate', 'daily'])
    for (const value of [limits[key] - 1, limits[key] + 0.5, max[key] + 1, String(limits[key])])
      await assert.rejects(saveContribution({ ...limits, [key]: value }))
  await assert.rejects(saveContribution({ ...limits, enabled: 1 }))
  assert.equal(state.writes, 0)
  await saveContribution(max)
  await saveContribution(limits)
})

test('two tabs contend for the last byte, restart and changes retain reservations', async (t) => {
  setup(t)
  const other = await import('../apps/web/contributions.js?other')
  await saveContribution(limits)
  for (const n of [CHUNK, CHUNK, CHUNK, CHUNK - 1]) {
    await authorizeUpload(n)
    t.mock.timers.tick(1000)
  }
  const results = await Promise.allSettled([authorizeUpload(1), other.authorizeUpload(1)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  await assert.rejects(authorizeUpload(1), /Daily/)
  const restart = await import('../apps/web/contributions.js?restart')
  assert.equal((await restart.readContribution()).bytes, MiB)
  await saveContribution({ ...limits, daily: 2 * MiB })
  await authorizeUpload(1)
  assert.equal((await saveContribution(limits)).bytes, MiB + 1)
  await assert.rejects(authorizeUpload(1), /Daily/)
})

test('UTC rollover preserves pacing, an earlier clock cannot replenish or overwrite usage', async (t) => {
  setup(t)
  t.mock.timers.setTime(now + 86400000 - 1)
  await saveContribution(limits)
  await authorizeUpload(CHUNK)
  t.mock.timers.tick(1)
  assert.deepEqual(await readContribution(), { ...limits, bytes: 0, day: '2026-03-02' })
  await authorizeUpload(262)
  t.mock.timers.setTime(now)
  await assert.rejects(authorizeUpload(1))
  await assert.rejects(saveContribution(limits))
  await assert.rejects(readContribution())
  t.mock.timers.setTime(now + 86400000)
  assert.equal((await readContribution()).bytes, 262)
})

test('one chunk burst, Save refills at previous rate', async (t) => {
  setup(t)
  await saveContribution(limits)
  await authorizeUpload(CHUNK)
  t.mock.timers.tick(500)
  await saveContribution({ ...limits, rate: 2 * CHUNK })
  const waiting = authorizeUpload(CHUNK)
  await setImmediate()
  t.mock.timers.tick(249)
  assert.equal((await readContribution()).bytes, CHUNK)
  t.mock.timers.tick(1)
  assert.equal((await waiting).bytes, 2 * CHUNK)
})

test('a waiting upload rechecks the daily quota lowered in another tab', async (t) => {
  setup(t)
  const other = await import('../apps/web/contributions.js?other')
  await saveContribution({ ...limits, daily: 2 * MiB })
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(1000)
    await authorizeUpload(CHUNK)
  }
  const waiting = assert.rejects(authorizeUpload(CHUNK), /Daily/)
  await setImmediate()
  await other.saveContribution(limits)
  t.mock.timers.tick(1000)
  await waiting
  assert.equal((await readContribution()).bytes, MiB)
})

test('cancellation after commit leaves the reservation intact', async (t) => {
  const state = setup(t)
  await saveContribution(limits)
  const controller = new AbortController()
  state.onCommit = () => controller.abort()
  await assert.rejects(authorizeUpload(27, controller.signal), { name: 'AbortError' })
  assert.equal((await readContribution()).bytes, 27)
})

test('cancellation before opening, during pacing and before read never spends', async (t) => {
  const state = setup(t)
  await saveContribution(limits)
  await assert.rejects(authorizeUpload(1, AbortSignal.abort()))
  await authorizeUpload(CHUNK)
  for (const block of [false, true]) {
    state.block = block
    const controller = new AbortController()
    const waiting = authorizeUpload(1, controller.signal)
    await setImmediate()
    controller.abort(false)
    await assert.rejects(waiting)
    state.resume?.()
    t.mock.timers.tick(1000)
  }
  state.block = false
  assert.equal((await readContribution()).bytes, CHUNK)
})

test('bounded pending queue times out and late opens cannot debit', async (t) => {
  const state = setup(t)
  await saveContribution(limits)
  state.block = true
  const queue = Array.from({ length: 8 }, () => assert.rejects(authorizeUpload(1), /timeout/))
  await assert.rejects(authorizeUpload(1), /busy/)
  t.mock.timers.tick(7000)
  await Promise.all(queue)
  state.resume()
  state.block = false
  assert.equal((await authorizeUpload(1)).bytes, 1)
})

test('aborted transactions, corrupt records and unavailable storage fail closed', async (t) => {
  const state = setup(t)
  await saveContribution(limits)
  state.abort = true
  await assert.rejects(authorizeUpload(1))
  state.abort = false
  assert.equal((await readContribution()).bytes, 0)
  const [saved] = state.rows
  for (const value of [
    null,
    undefined,
    {},
    { ...saved, rate: 1 },
    { ...saved, credit: -1 },
    { ...saved, bytes: NaN },
    { ...saved, at: -1 },
  ]) {
    state.rows = [value]
    await assert.rejects(readContribution())
    await assert.rejects(saveContribution(limits))
    await assert.rejects(authorizeUpload(1))
  }
  delete globalThis.indexedDB
  await assert.rejects(authorizeUpload(1))
})

test('a stale form cannot undo a newer daily limit or silently disable it', async (t) => {
  const state = setup(t)
  const stale = await readContribution()
  const enabled = await saveContribution({ ...limits, daily: 8 * MiB }, stale)
  await saveContribution(limits, enabled)
  for (let i = 0; i < 4; i++) {
    await authorizeUpload(CHUNK)
    t.mock.timers.tick(1000)
  }
  const writes = state.writes
  for (const form of [stale, enabled]) {
    assert.equal(await saveContribution({ ...form, space: 2 * MiB }, form), null)
    await assert.rejects(authorizeUpload(1), /Daily/)
  }
  assert.equal(state.writes, writes)
})

test('a concurrent reservation changes usage but leaves an open settings form valid', async (t) => {
  setup(t)
  const initial = await saveContribution(limits)
  await authorizeUpload(17)
  const updated = await saveContribution({ ...limits, space: 2 * MiB }, initial)
  assert.equal(updated.space, 2 * MiB)
  assert.equal(updated.bytes, 17)
})

test('withdrawal during pacing cancels all unpaid pieces before the next debit', async (t) => {
  const state = setup(t)
  const { uploadReader } = await import('../apps/web/upload.js')
  const book = { id: 'a'.repeat(64), parts: ['part'], size: CHUNK }
  let ready = true
  const read = uploadReader(
    { seeds: new Set() },
    {
      books: () => (ready ? [book] : []),
      readPiece: assert.fail,
    },
    authorizeUpload,
  )
  await saveContribution(limits)
  await authorizeUpload(CHUNK)
  const before = state.writes
  const waits = Array.from({ length: 3 }, () =>
    assert.rejects(read({ id: book.id, index: 0 }), /withdrawn/),
  )
  await setImmediate()
  ready = false
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(1000)
    await setImmediate()
  }
  await Promise.all(waits)
  assert.equal(state.writes, before)
  assert.equal((await readContribution()).bytes, CHUNK)
})

test('two publishing tabs share a single timed burst even when peer requests overlap', async (t) => {
  setup(t)
  const other = await import('../apps/web/contributions.js?overlap')
  await saveContribution(limits)
  const pieces = Promise.all([
    authorizeUpload(CHUNK),
    other.authorizeUpload(CHUNK),
    authorizeUpload(CHUNK),
    other.authorizeUpload(CHUNK),
  ])
  await setImmediate()
  for (let used = 1; used <= 3; used++) {
    t.mock.timers.tick(999)
    assert.equal((await readContribution()).bytes, used * CHUNK)
    t.mock.timers.tick(1)
    await setImmediate()
  }
  await pieces
  assert.equal((await readContribution()).bytes, 4 * CHUNK)
})
