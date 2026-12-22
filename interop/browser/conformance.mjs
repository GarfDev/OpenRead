import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createPublicKey, verify } from 'node:crypto'
import { verifyEvent } from 'nostr-tools/pure'
import { topic, roomKey, derive, unpack } from './transport.mjs'

const v = JSON.parse(
  await readFile(new URL('../../protocol/vectors/browser.json', import.meta.url)),
)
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
test('reproduce the SDP and trickle envelopes from their separate inputs', async () => {
  const key = await crypto.subtle.importKey('raw', roomKey, 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ])
  const { offerId } = v.envelope
  const [offer, answer, ice] = v.signaling
  assert.deepEqual(
    v.signaling.map((x) => [x.fieldName, x.senderPeerId]),
    [
      ['offer', initiator],
      ['answer', responder],
      ['candidate', initiator],
    ],
  )
  for (const row of [v.envelope, ...v.signaling]) {
    const { fieldName, senderPeerId, ivHex, plain } = row
    assert.equal(row.offerId, offerId)
    const iv = Buffer.from(ivHex, 'hex')
    assert.equal(iv.length, 12)
    const aad = [fieldName, senderPeerId, offerId].join('|')
    assert.equal(aad, row.aad)
    const cipher = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: Buffer.from(aad) },
      key,
      Buffer.from(plain),
    )
    assert.equal(Buffer.concat([iv, Buffer.from(cipher)]).toString('base64url'), row.packed)
    assert.equal(await unpack(key, fieldName, senderPeerId, offerId, row.packed), plain)
  }
  for (const [sdp, claims] of [
    [offer.plain, one],
    [answer.plain, two],
  ]) {
    const fingerprints = sdp
      .split('\r\n')
      .filter((line) => line.startsWith('a=fingerprint:'))
      .map((line) => line.slice('a=fingerprint:'.length).trim().toLowerCase())
    assert.deepEqual([...new Set(fingerprints)].sort(), claims.dtls)
  }
  const c = JSON.parse(ice.plain)
  assert(offer.plain.includes('a=ice-ufrag:' + c.usernameFragment + '\r\n'))
  assert(offer.plain.includes('a=mid:' + c.sdpMid + '\r\n'))
  assert.equal(c.sdpMLineIndex, 0)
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
