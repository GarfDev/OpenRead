import assert from 'node:assert/strict'
import { test } from 'node:test'
import { relayWindow, relayBudget, retryRoute } from '../apps/web/relay-rotation.js'

test('adjacent UTC slots intersect across wrap, demand never escapes the approved list', () => {
  for (const count of [1, 2, 3, 5, 30]) {
    const urls = Array.from({ length: count }, (_, i) => String(i))
    const reached = new Set()
    for (let i = 0; i < count; i++) {
      const a = relayWindow(urls, i * 5000 + 4999, false)
      const b = relayWindow(urls, (i + 1) * 5000, false)
      const more = relayWindow(urls, i * 5000, true)
      assert.equal(a.size, Math.min(count, 2))
      assert.equal(more.size, Math.min(count, 3))
      assert([...a].some((x) => b.has(x)))
      assert([...a].every((x) => more.has(x)))
      for (const x of a) reached.add(x)
    }
    assert.deepEqual(reached, new Set(urls))
  }
  assert.equal(relayWindow([], 0, true).size, 0)
})

test('frame, character, signer, socket and pooled quotas reset independently of key churn', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const allow = relayBudget()
  for (const client of ['a', 'b']) {
    for (let i = 0; i < 512; i++) assert(allow(client, 'frames', null, 4096))
    assert(!allow(client, 'frames', null, 1))
  }
  assert(!allow('c', 'frames', null, 1))
  t.mock.timers.tick(1000)
  assert(!allow('a', 'frames', null, 2097153))
  assert(allow('a', 'frames', null, 1))
  for (let i = 0; i < 16; i++) assert(allow('a', 'root', 'same'))
  assert(!allow('b', 'root', 'same'))
  for (let i = 0; i < 32; i++) assert(allow('a', 'root', 'new' + i))
  assert(!allow('a', 'root', 'next'))
  for (let i = 0; i < 16; i++) assert(allow('b', 'root', 'new' + i))
  assert(!allow('c', 'root', 'fresh'))
  assert(allow('a', 'signal', 'same'))
  for (let i = 0; i < 50; i++) {
    assert(allow('a', 'stop', 'same'))
    assert(allow(null, 'publish'))
  }
  assert(!allow('b', 'stop', 'same'))
  assert(!allow(null, 'publish'))
  t.mock.timers.tick(1000)
  assert(allow('a', 'root', 'same'))
  assert(allow(null, 'publish'))
})

test('recovery learns a working approved path for one lease and falls back by last try', () => {
  const a = { published: 1 },
    b = { published: 8, preferredUntil: 90000 }
  assert.equal(retryRoute([a, b], 80000), b)
  assert.equal(retryRoute([a, b], 90000), a)
  assert.equal(retryRoute([a], 80000), a)
  assert.equal(retryRoute([], 80000), undefined)
})
