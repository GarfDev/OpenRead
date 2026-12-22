import assert from 'node:assert/strict'
import { test } from 'node:test'
import { finalizeEvent, generateSecretKey, verifyEvent } from 'nostr-tools/pure'
import { createProviderSigner, readProvider } from '../src/provider-records.js'
import { createListingStops } from '../src/listing-stops.js'

const peer = 'A'.repeat(20)
const digest = '7'.repeat(64)
const now = 1700000000000

test('opaque notice blocks exactly one signed listing even when delivered first', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const signer = createProviderSigner(peer)
  const independent = createProviderSigner(peer)
  const book = signer.sign(digest, true)
  const stop = signer.stop(book)
  const cache = createListingStops()
  const permits = (e) => cache.permits(e, readProvider(e))
  assert.equal(stop.content, '')
  for (const field of [peer, digest, book.id, book.sig])
    assert(!JSON.stringify(stop).includes(field))
  assert.throws(() => independent.stop(book))
  assert(verifyEvent(stop))
  assert(cache.notice(JSON.parse(JSON.stringify(stop))))
  assert(!cache.notice(stop))
  assert(!permits(book))
  assert(permits(independent.sign(digest, true)))
  assert(permits(signer.sign(digest, true)))
  assert(permits(signer.sign('8'.repeat(64), true)))
  t.mock.timers.tick(60000)
  assert(!createListingStops().notice(stop))
  assert(!permits(book))
})

test('RTC withdrawal is a floor across lookups and cannot censor an independent source', () => {
  const cache = createListingStops()
  const a = createProviderSigner(peer)
  const b = createProviderSigner(peer)
  const first = a.sign(digest, true)
  const revoke = a.sign(digest, false)
  assert(cache.withdraw(readProvider(revoke)))
  assert(!cache.withdraw(readProvider(revoke)))
  assert(!cache.permits(first, readProvider(first)))
  for (const event of [a.sign(digest, true), b.sign(digest, true)])
    assert(cache.permits(event, readProvider(event)))
  assert.throws(() => a.stop(revoke))
})

test('another key, a malformed event or a modified verified object cannot cancel a listing', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const signer = createProviderSigner(peer)
  const book = signer.sign(digest, true)
  const stop = signer.stop(book)
  const cache = createListingStops()
  const copy = (event) => JSON.parse(JSON.stringify(event))
  const forge = finalizeEvent(copy(stop), generateSecretKey())
  assert(cache.notice(forge))
  assert(cache.permits(book, readProvider(book)))
  for (const patch of [
    { kind: 20747 },
    { extra: 1 },
    { content: 'x' },
    { tags: null },
    { sig: 'f'.repeat(128) },
    { created_at: now / 1000 + 6 },
  ])
    assert(!cache.notice({ ...stop, ...patch }))
  assert(verifyEvent(stop))
  stop.tags[0][1] = 'f'.repeat(64)
  assert(!cache.notice(stop))
  assert(cache.permits(book, readProvider(book)))
  signer.close()
  assert.throws(() => signer.stop(book))
  assert.throws(() => signer.signPage(digest))
})

test('issuer quota overflow fails closed for that signer while other sources still work', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const cache = createListingStops()
  const a = createProviderSigner(peer),
    b = createProviderSigner(peer)
  for (let i = 0; i < 140; i++)
    cache.withdraw({
      key: a.key,
      peerId: peer,
      digest: i.toString(16).padStart(64, '0'),
      seq: 2,
      expires: now + 60000,
      available: false,
    })
  const x = a.sign(digest, true),
    y = b.sign(digest, true)
  assert(!cache.permits(x, readProvider(x)))
  assert(cache.permits(y, readProvider(y)))
  t.mock.timers.tick(65000)
  const z = a.sign(digest, true)
  assert(cache.permits(z, readProvider(z)))
})
test('a clock correction cannot leave a live lease after the stop expires', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const s = createProviderSigner(peer)
  const old = s.sign(digest, true)
  t.mock.timers.setTime(now - 5000)
  const cache = createListingStops()
  assert(cache.notice(s.stop(old)))
  t.mock.timers.tick(60000)
  assert(readProvider(old))
  assert(!cache.permits(old, readProvider(old)))
})
