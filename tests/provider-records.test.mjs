import assert from 'node:assert/strict'
import { test } from 'node:test'
import { finalizeEvent, generateSecretKey, verifyEvent } from 'nostr-tools/pure'
import { createProviderSigner, readProvider } from '../apps/web/provider-records.js'

const peerId = 'Abc12345678901234567'
const digest = 'a'.repeat(64)
const other = 'b'.repeat(64)
const domain = 'openread-provider-v1'
const now = 1700000000000
const tuple = [domain, peerId, digest, true, 1]

test('one room orders refreshes and withdrawals across digests even in one millisecond', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const signer = createProviderSigner(peerId)
  t.after(() => signer.close())
  assert.match(signer.key, /^[a-f0-9]{64}$/)
  let seq = 0
  for (const [id, available] of [
    [digest, true],
    [other, true],
    [digest, true],
    [digest, false],
    [digest, true],
  ]) {
    const raw = JSON.stringify(signer.sign(id, available))
    assert.ok(Buffer.byteLength(raw) <= 512)
    const event = JSON.parse(raw)
    assert.equal(event.kind, 20747)
    assert.equal(event.created_at, now / 1000)
    assert.deepEqual(event.tags, [])
    assert.equal(verifyEvent(event), true)
    assert.deepEqual(readProvider(event), {
      peerId,
      key: signer.key,
      digest: id,
      available,
      seq: ++seq,
      expires: now + 60000,
    })
  }
})

test('rejoining under the same peer ID creates an independent key and close is final', () => {
  const a = createProviderSigner(peerId)
  const b = createProviderSigner(peerId)
  assert.notEqual(a.key, b.key)
  const original = a.sign(digest, true)
  a.close()
  a.close()
  assert.throws(() => a.sign(digest, false))
  assert.equal(readProvider(original).key, a.key)
  const fresh = b.sign(digest, true)
  assert.equal(readProvider(fresh).seq, 1)
  assert.equal(readProvider(fresh).key, b.key)
  assert.equal(readProvider({ ...original, pubkey: b.key }), null)
  b.close()
})

test('reject altered signatures, fields and digests even with a cached verification', () => {
  const signer = createProviderSigner(peerId)
  const event = signer.sign(digest, true)
  signer.close()
  assert.ok(readProvider(event))
  for (const patch of [
    { content: event.content.replace(digest, other) },
    { content: event.content.replace('true', 'false') },
    { content: event.content.replace(peerId, 'z'.repeat(20)) },
    { created_at: event.created_at - 1 },
    { sig: '0'.repeat(128) },
    { id: 'f'.repeat(64) },
    { url: 'https://unused.invalid' },
    { content: 'x'.repeat(10000) },
    { tags: null },
    { created_at: null },
    { pubkey: [] },
    { sig: undefined },
  ])
    assert.equal(readProvider({ ...event, ...patch }), null)
  event.content = event.content.replace(digest, other)
  assert.equal(readProvider(event), null)
  for (const invalid of [null, undefined, [], {}, '{}', true])
    assert.equal(readProvider(invalid), null)
})

test('freshness uses signed seconds, at most five seconds ahead and a strict 60 second TTL', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const signer = createProviderSigner(peerId)
  t.after(() => signer.close())
  const publish = signer.sign(digest, true)
  t.mock.timers.tick(59999)
  assert.equal(readProvider(publish).expires, now + 60000)
  const withdrawal = signer.sign(digest, false)
  t.mock.timers.tick(1)
  assert.equal(readProvider(publish), null)
  assert.equal(readProvider(withdrawal).expires, now + 119000)
  t.mock.timers.tick(59000)
  assert.equal(readProvider(withdrawal), null)
  t.mock.timers.setTime(now - 5000)
  assert.ok(readProvider(publish))
  t.mock.timers.setTime(now - 5001)
  assert.equal(readProvider(publish), null)
})

test('invalid input never produces a signed provider record', () => {
  for (const invalid of [
    null,
    [peerId],
    peerId.slice(1),
    peerId + 'a',
    '_'.repeat(20),
    'https://test.invalid',
  ])
    assert.throws(() => createProviderSigner(invalid))
  const signer = createProviderSigner(peerId)
  for (const invalid of [null, [digest], digest.slice(1), digest.toUpperCase(), digest + '0'])
    assert.throws(() => signer.sign(invalid, true))
  for (const flag of [undefined, null, 'true', 0, 1]) assert.throws(() => signer.sign(digest, flag))
  assert.equal(readProvider(signer.sign(digest, true)).seq, 1)
  signer.close()
})

test('even valid signatures cannot add fields, change domains or smuggle a URL', () => {
  const secret = generateSecretKey()
  const signed = (overrides) =>
    finalizeEvent(
      {
        kind: 20747,
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
        content: JSON.stringify(tuple),
        ...overrides,
      },
      secret,
    )
  for (const patch of [
    { kind: 20746 },
    { tags: [['url', 'https://unused.invalid']] },
    { created_at: Math.floor(Date.now() / 1000) + 0.125 },
    { content: 'not JSON' },
    { content: JSON.stringify(tuple) + ' ' },
    ...[
      ['openread-provider-v2', ...tuple.slice(1)],
      [domain, 'https://test.invalid', digest, true, 1],
      [domain, peerId, digest.toUpperCase(), true, 1],
      [domain, peerId, digest, 'true', 1],
      [...tuple, 'https://unused.invalid'],
      ...[0, -1, 1.5, '2', Number.MAX_SAFE_INTEGER + 1].map((seq) => [
        domain,
        peerId,
        digest,
        true,
        seq,
      ]),
    ].map((fields) => ({ content: JSON.stringify(fields) })),
  ])
    assert.equal(readProvider(signed(patch)), null)
  const largest = signed({
    content: JSON.stringify([domain, peerId, digest, false, Number.MAX_SAFE_INTEGER]),
  })
  assert.equal(readProvider(largest).seq, Number.MAX_SAFE_INTEGER)
  assert.ok(Buffer.byteLength(JSON.stringify(largest)) <= 512)
  secret.fill(0)
})
