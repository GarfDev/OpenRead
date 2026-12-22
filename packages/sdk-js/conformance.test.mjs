import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { v2 } from 'nostr-tools/nip44'
import { connect, createReader, openAnswer, readSignal, topic } from './index.js'
import { parseManifest } from './reader.js'
import unified from '../../protocol/vectors/unified.json' with { type: 'json' }
import vectors from '../../protocol/vectors/host.json' with { type: 'json' }

const { summary, parts } = vectors
const digest = (b) => createHash('sha256').update(b).digest('hex')
const frame = (seq, flag, body = '') => {
  const b = Buffer.from(body)
  const data = new ArrayBuffer(5 + b.length)
  const view = new DataView(data)
  view.setUint32(0, seq)
  view.setUint8(4, flag)
  new Uint8Array(data, 5).set(b)
  return data
}
const fromHex = (hex) => Uint8Array.from(Buffer.from(hex, 'hex')).buffer

function setup(capabilities) {
  const sent = []
  const channel = {
    readyState: 'open',
    close() {
      this.readyState = 'closed'
    },
    send(raw) {
      sent.push(JSON.parse(raw))
    },
  }
  const reader = createReader(channel, capabilities)
  return { reader, sent, channel, push: (data) => channel.onmessage({ data }) }
}

test('RTC v1 discovery checks signature, freshness, tag and subscription before selection', () => {
  const signer = generateSecretKey()
  const clock = Math.floor(Date.now() / 1000)
  const presence = (fields = {}) =>
    finalizeEvent(
      { kind: 20744, content: '', tags: [['t', topic]], created_at: clock, ...fields },
      signer,
    )
  const raw = (event, sub = topic) => JSON.stringify(['EVENT', sub, event])
  const valid = presence()
  assert.equal(topic, vectors.topic)
  assert.equal(readSignal(raw(valid)).id, valid.id)
  for (const bad of [
    raw(valid, 'other'),
    raw({ ...valid, sig: '0'.repeat(128) }),
    raw({ ...valid, extra: true }),
    raw(presence({ created_at: clock - 32 })),
    raw(presence({ created_at: clock + 60 })),
    raw(presence({ content: 'extra' })),
    raw(
      presence({
        tags: [
          ['t', topic],
          ['t', 'extra'],
        ],
      }),
    ),
    raw(presence({ kind: 20745 })),
    'x'.repeat(32769),
    '{',
  ])
    assert.equal(readSignal(bad), undefined)
  assert.equal(
    readSignal(raw(valid), null, null, () => false),
    undefined,
  )
})

test('signed NIP-44 answer binds both keys and the exact offer, rejects extra media and ICE floods', () => {
  const client = generateSecretKey(),
    host = generateSecretKey()
  const self = getPublicKey(client),
    peer = getPublicKey(host)
  const key = v2.utils.getConversationKey(client, peer)
  const offer = 'b'.repeat(64)
  const sdp = 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
  function answer(body) {
    const content = v2.encrypt(JSON.stringify(body), v2.utils.getConversationKey(host, self))
    const event = finalizeEvent(
      { kind: 20746, content, tags: [['p', self]], created_at: Math.floor(Date.now() / 1000) },
      host,
    )
    return JSON.stringify(['EVENT', topic, event])
  }
  const valid = answer({ offer, sdp, textSearch: 1 })
  const event = readSignal(valid, self, peer)
  assert.equal(openAnswer(event, offer, key).textSearch, 1)
  assert.equal(readSignal(valid, peer, peer), undefined)
  assert.equal(readSignal(valid, self, self), undefined)
  assert.throws(() => openAnswer(event, 'a'.repeat(64), key))
  for (const value of [
    '',
    sdp + 'm=video 1 RTP/AVP 0\r\n',
    sdp + 'a=candidate:1\r\n'.repeat(33),
    sdp + 'x'.repeat(12288),
  ]) {
    assert.throws(() =>
      openAnswer(readSignal(answer({ offer, sdp: value }), self, peer), offer, key),
    )
  }
})

test('no dialing without a valid endpoint, key and live consent', async () => {
  for (const options of [
    { relay: 'file:///tmp/example' },
    { relay: 'ws://127.0.0.1:1/#other' },
    { relay: 'ws://127.0.0.1:1', hostKey: 'invalid' },
  ])
    await assert.rejects(connect(options))
  await assert.rejects(connect({ relay: 'ws://127.0.0.1:1', signal: AbortSignal.abort() }), {
    name: 'AbortError',
  })
})

test('portable transcript: ping, text and legacy search, pinned manifest and split final piece', async () => {
  const { reader, sent, push } = setup(vectors)
  const revision = digest('')
  const ping = reader.ping()
  push(frame(1, 1, revision))
  assert.equal(await ping, revision)
  const text = reader.search(' ĐẤT ')
  const rows = Buffer.from(JSON.stringify([{ ...summary, title: 'Đất' }]))
  const split = rows.indexOf('Đ') + 1
  push(frame(2, 0, rows.subarray(0, split)))
  push(frame(2, 1, rows.subarray(split)))
  assert.equal((await text)[0].title, 'Đất')
  const legacy = reader.search('abc', { legacy: true })
  push(frame(3, 1, '[]'))
  assert.deepEqual(await legacy, [])
  const result = reader.download(summary)
  push(frame(4, 1, JSON.stringify({ ...summary, parts })))
  await new Promise((resolve) => setImmediate(resolve))
  for (const hex of vectors.pieceFramesHex) push(fromHex(hex))
  assert.equal(Buffer.from(await result).toString(), 'abc')
  assert.deepEqual(sent, vectors.requests)
  reader.close()
})

test('capabilities require numeric 1, digest lookup uses legacy even with textSearch', async () => {
  for (const caps of [{}, { textSearch: '1' }, { textSearch: true }, { textSearch: 1 }]) {
    const { reader, sent, push } = setup(caps)
    const result = reader.search(caps.textSearch === 1 ? summary.id : 'abc')
    assert.equal(sent[0].op, 'search')
    push(frame(1, 1, '[]'))
    await result
  }
})

test('reject unsafe names, wrong size, digest and part count before requesting data', () => {
  const manifest = { ...summary, parts }
  assert.deepEqual(parseManifest(manifest, summary.id), manifest)
  assert.throws(() => parseManifest(manifest, digest('other')))
  for (const bad of vectors.invalidManifestOverrides)
    assert.throws(() => parseManifest({ ...manifest, ...bad }, summary.id))
})

test('malformed frames close the channel, including overflow across messages', async () => {
  for (const data of [
    ...Object.values(vectors.invalidFirstFramesHex).map(fromHex),
    'text',
    frame(1, 1, '0'.repeat(65)),
    frame(1, 0, Buffer.alloc(16380)),
  ]) {
    const { reader, push, channel } = setup()
    const ping = reader.ping()
    push(data)
    await assert.rejects(ping, /Invalid frame/)
    assert.equal(channel.readyState, 'closed')
  }
  const { reader, push } = setup()
  const search = reader.search('abc')
  for (let i = 0; i < 7; i++) push(frame(1, 0, Buffer.alloc(16379)))
  await assert.rejects(search, /Invalid frame/)
})

test('unavailable is distinct from a miss and permits a new request, close cancels the waiter', async () => {
  const { reader, push } = setup()
  const manifest = reader.manifest(summary.id)
  await assert.rejects(reader.ping(), /pending/)
  push(fromHex(vectors.unavailableHex))
  await assert.rejects(manifest, /Unavailable/)
  const ping = reader.ping()
  reader.close()
  await assert.rejects(ping, /Disconnected/)
  await assert.rejects(reader.ping(), /Disconnected/)
})

test('bound query and response shapes, reject duplicate IDs and invalid UTF-8', async () => {
  const { reader, sent } = setup()
  for (const query of ['ab', 'a'.repeat(193), 'a\u0000bc'])
    await assert.rejects(reader.search(query))
  assert.equal(sent.length, 0)
  for (const data of [
    Buffer.from([255]),
    '{}',
    '[',
    JSON.stringify([summary, summary]),
    JSON.stringify(Array(51).fill(summary)),
    JSON.stringify([summary]),
  ]) {
    const { reader, push } = setup()
    const search = reader.search(digest('other'))
    push(frame(1, 1, data))
    await assert.rejects(search)
  }
})

test('independent part and final digest checks, size changes and withdrawal all fail closed', async () => {
  for (const [part, piece, size, message] of [
    [digest('bad'), 'abc', 3, /Invalid piece/],
    [digest('ab'), 'ab', 3, /Invalid piece/],
    [digest('bad'), 'bad', 3, /Invalid file digest/],
    [summary.id, 'abc', 4, /Size changed/],
    [summary.id, null, 3, /Unavailable/],
  ]) {
    const { reader, channel } = setup()
    channel.send = (raw) => {
      const { op, seq } = JSON.parse(raw)
      const data =
        op === 'manifest'
          ? frame(seq, 1, JSON.stringify({ ...summary, parts: [part] }))
          : piece === null
            ? frame(seq, 2)
            : frame(seq, 1, piece)
      channel.onmessage({ data })
    }
    await assert.rejects(reader.download({ ...summary, size }), message)
  }
})

test('mixed searches share the six-request allowance and a queued send is cancellable', async () => {
  const { reader, push, sent } = setup({ textSearch: 1 })
  for (let i = 1; i <= 6; i++) {
    const reply = reader.search('abc', { legacy: i % 2 === 0 })
    assert.equal(sent.length, i)
    push(frame(i, 1, '[]'))
    await reply
  }
  const seventh = reader.search('abc')
  assert.equal(sent.length, 6)
  reader.close()
  await assert.rejects(seventh, /Disconnected/)
})

test('deadline aborts a stalled continuation and rejects subsequent reads', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { reader, push, channel } = setup()
  const request = reader.manifest(summary.id)
  push(frame(1, 0, '{'))
  t.mock.timers.tick(12000)
  await assert.rejects(request, /timeout/)
  assert.equal(channel.readyState, 'closed')
  await assert.rejects(reader.ping(), /Disconnected/)
})

test('a pinned piece requires a valid zero-based index, exact final length and matching hash', async () => {
  const { reader, push, sent } = setup()
  const pinned = { ...summary, parts }
  for (const bad of [-1, 1, 0.5, '0'])
    await assert.rejects(reader.piece(pinned, bad), /Invalid piece index/)
  assert.equal(sent.length, 0)
  const piece = reader.piece(pinned, 0)
  assert.deepEqual(sent, [{ op: 'piece', seq: 1, id: summary.id, index: 0 }])
  push(frame(1, 1, 'abc'))
  assert.equal(Buffer.from(await piece).toString(), 'abc')
  const stale = reader.piece(pinned, 0)
  push(frame(2, 2))
  await assert.rejects(stale, /Unavailable/)
})

test('select UPP per session and retain the two previous native search bindings', async () => {
  for (const { offer: caps, native: op } of unified.cases) {
    const { reader, push, sent } = setup(caps)
    const rows = reader.search('Vườn')
    assert.deepEqual(sent[0], { op, seq: 1, query: 'vườn' })
    push(frame(1, 1, '[]'))
    assert.deepEqual(await rows, [])
  }
})
