import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createPublicKey, verify } from 'node:crypto'
import { verifyEvent } from 'nostr-tools/pure'
import { topic, roomKey, derive, unpack } from './transport.mjs'

const v = JSON.parse(await readFile(new URL('vectors.json', import.meta.url)))
const { one, two, three, initiator, responder, transcript } = v.handshake
test('room, inbox and ephemeral NIP-01 challenge at the fixture clock', () => {
  assert.deepEqual(topic(), v.root)
  assert.deepEqual(topic(v.peerId), v.inbox)
  assert.equal(roomKey.toString('hex'), v.roomKeyHex)
  for (const [event, id] of [
    [v.hello, null],
    [v.answer, initiator],
  ]) {
    const [t, kind] = topic(id)
    assert.equal(event.kind, kind)
    assert.deepEqual(event.tags, [['x', t]])
    assert(verifyEvent(event))
    assert(Math.abs(1700000001 - event.created_at) <= 5)
  }
  assert.equal(JSON.parse(v.hello.content).peerId, initiator)
  assert.equal(JSON.parse(v.answer.content).response, v.hello.id)
})
test('SDP field envelope', async () => {
  const key = await crypto.subtle.importKey('raw', roomKey, 'AES-GCM', false, ['decrypt'])
  const { packed, aad, plain } = v.envelope
  assert.equal(aad, 'offer|' + initiator + '|Ab0123456789')
  assert.equal(await unpack(key, 'offer', initiator, 'Ab0123456789', packed), plain)
})
test('two endpoint IDs, two user IDs and four P-256 proofs', () => {
  assert(initiator < responder)
  assert.equal(
    transcript,
    JSON.stringify([
      'trystero:id-hs:v2',
      'openread-p2p-v3',
      'community',
      initiator,
      responder,
      one.n,
      two.n,
      one.dtls,
      two.dtls,
      one.uid,
      two.uid,
    ]),
  )
  for (const [msg, proof, id] of [
    [one, three, initiator],
    [two, two, responder],
  ]) {
    assert.equal(derive(msg.pk), id)
    assert.equal(derive(msg.uk, true), msg.uid)
    for (const [key, sig] of [
      [msg.pk, proof.ps],
      [msg.uk, proof.us],
    ]) {
      const [x, y] = key.split('.')
      const pub = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x, y } })
      assert(
        verify(
          'sha256',
          Buffer.from(transcript),
          { key: pub, dsaEncoding: 'ieee-p1363' },
          Buffer.from(sig, 'base64url'),
        ),
      )
    }
  }
})
