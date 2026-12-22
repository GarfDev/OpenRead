import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { closestProviders, lookupProviders } from '../apps/web/provider-lookup.js'

const hex = (n) => n.toString(16).padStart(64, '0')
const contact = (n) => ({ peerId: String(n).padStart(20, 'A'), key: hex(n) })
const digest = hex(0)
const hang = () => new Promise(() => {})

test('rank by all 256 XOR bits, omit invalid entries and duplicate paths', () => {
  const a = contact(8)
  const b = contact(11)
  const c = contact(7)
  const far = { ...contact(3), key: '8' + '0'.repeat(62) + 'a' }
  const contacts = Object.freeze([
    far,
    c,
    null,
    { ...a, key: 'A'.repeat(64) },
    { ...a, key: '0' },
    { ...a, peerId: 'bad' },
    { ...a, peerId: '!'.repeat(20) },
    { ...a, url: 'ignored' },
    b,
    a,
    { ...b, peerId: contact(2).peerId },
  ])
  assert.deepEqual(closestProviders(hex(10), contacts, 4), [b, a, c, far])
  assert.deepEqual(closestProviders(hex(10), contacts, 2), [b, a])
  assert.deepEqual(closestProviders('wrong', contacts, 3), [])
  assert.deepEqual(closestProviders(digest, contacts, -1), [])
})

test('the second path reaches a provider through referrals without waiting for the first', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const [dead, via, next, source] = [1, 9, 4, 3].map(contact)
  const calls = []
  let blocked
  const found = await lookupProviders({
    digest,
    contacts: [via, dead],
    probe(peer, signal) {
      calls.push(peer)
      if (peer.key === dead.key) {
        blocked = signal
        return hang()
      }
      if (peer.key === via.key) return { contacts: [dead, via, next, next] }
      return { contacts: [via], providers: [source] }
    },
    confirm: (peer) => peer.key === source.key,
  })
  assert(found)
  assert.deepEqual(calls, [dead, via, next])
  assert(blocked.aborted)
})

test('a failed nearest referral cannot monopolize the queue or exclude the direct backup', async () => {
  const seeds = [90, 91, 92, 93].map(contact)
  const called = []
  const checked = []
  const found = await lookupProviders({
    digest,
    contacts: seeds,
    probe(peer) {
      called.push(peer)
      if (peer.key === seeds[0].key) throw Error('offline')
      if (peer.key === seeds.at(-1).key) return { providers: [contact(5), contact(4)] }
      return { contacts: Array.from({ length: 8 }, (_, i) => contact(i + 1)) }
    },
    confirm(peer) {
      checked.push(peer)
      if (peer.key === hex(4)) return Promise.reject(Error('gone'))
      return peer.key === hex(5)
    },
  })
  assert(found)
  assert.deepEqual(checked, [contact(4), contact(5)])
  assert(called.slice(0, 5).some((p) => p.key === hex(93)))
})

test('cycles and duplicate providers get one probe and one separate direct check per peer', async () => {
  const peers = [1, 2].map(contact)
  const seen = [],
    checks = []
  const ok = await lookupProviders({
    digest,
    contacts: [null, ...peers, ...peers],
    probe(p) {
      seen.push(p)
      return { contacts: [...peers, ...peers], providers: peers }
    },
    confirm(p) {
      checks.push(p)
      return { unconfirmed: true }
    },
  })
  assert(!ok)
  assert.deepEqual(seen, peers)
  assert.deepEqual(checks, peers)
})

test('bound referral work per response, overall and in flight during a flood', async () => {
  let probes = 0,
    checks = 0,
    active = 0,
    peak = 0,
    reads = 0
  const flood = (offset) =>
    new Proxy(Array(8).fill(null), {
      get(array, key) {
        if (key === 'length') return 1000000
        if (/^\d+$/.test(String(key))) {
          reads++
          return contact(offset + Number(key))
        }
        return array[key]
      },
    })
  async function work() {
    peak = Math.max(peak, ++active)
    await setImmediate()
    active--
  }
  assert.equal(
    await lookupProviders({
      digest,
      contacts: [contact(1), contact(2), contact(3)],
      async probe() {
        await work()
        const offset = ++probes * 100
        return { contacts: flood(offset), providers: flood(offset + 50) }
      },
      async confirm() {
        checks++
        await work()
        return false
      },
    }),
    false,
  )
  assert.deepEqual({ probes, checks, peak, reads }, { probes: 12, checks: 6, peak: 3, reads: 120 })
})

test('per-peer timeouts release slots and the overall deadline leaves fallback available', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const outer = new AbortController()
  const calls = []
  const result = lookupProviders({
    digest,
    contacts: Array.from({ length: 18 }, (_, i) => contact(i)),
    signal: outer.signal,
    probe(_, signal) {
      calls.push(signal)
      return hang()
    },
  })
  await setImmediate()
  assert.equal(calls.length, 3)
  for (const expected of [6, 9, 9]) {
    t.mock.timers.tick(2000)
    await setImmediate()
    assert.equal(calls.length, expected)
  }
  assert.equal(await result, false)
  assert(calls.every((s) => s.aborted))
  assert(!outer.signal.aborted)
})

test('cancel aborts an in-flight confirmation and ignores a late success', async () => {
  const controller = new AbortController()
  let attempts = 0,
    pending
  const late = Promise.withResolvers()
  const options = {
    digest,
    contacts: [contact(1)],
    signal: controller.signal,
    probe() {
      attempts++
      return { providers: [contact(2)] }
    },
    confirm(_, signal) {
      pending = signal
      return late.promise
    },
  }
  const result = lookupProviders(options)
  await setImmediate()
  controller.abort()
  assert.equal(await result, false)
  assert(pending.aborted)
  late.resolve(true)
  assert.equal(await lookupProviders(options), false)
  assert.equal(attempts, 1)
})

test('stalled confirmations leave room for a backup probe and expire independently', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const visited = []
  const slow = []
  const result = lookupProviders({
    digest,
    contacts: [1, 2, 3, 4].map(contact),
    probe(peer) {
      visited.push(peer)
      return { providers: [contact(Number.parseInt(peer.key, 16) + 10)] }
    },
    confirm(peer, signal) {
      if (peer.key === hex(14)) return true
      slow.push(signal)
      return hang()
    },
  })
  await setImmediate()
  assert.deepEqual(visited, [1, 2, 3, 4].map(contact))
  assert.equal(slow.length, 3)
  t.mock.timers.tick(3000)
  assert(await result)
  assert(slow.every((signal) => signal.aborted))
})

test('a malformed digest or a roster without usable contacts cannot start traffic', async () => {
  let calls = 0
  const probe = () => {
    calls++
  }
  assert.equal(await lookupProviders({ digest: 'short', contacts: [contact(1)], probe }), false)
  assert.equal(await lookupProviders({ digest, contacts: [null, {}, 1], probe }), false)
  assert.equal(calls, 0)
})

test('many unhelpful near keys leave a slot for another connected key range', async () => {
  const peer = { ...contact(99), key: 'f'.repeat(64) }
  const contacts = [...Array.from({ length: 80 }, (_, i) => contact(i)), peer]
  assert(
    await lookupProviders({
      digest,
      contacts,
      probe: async (p) => (p.key === peer.key ? { providers: [contact(101)] } : {}),
      confirm: async (p) => p.key === hex(101),
    }),
  )
})
