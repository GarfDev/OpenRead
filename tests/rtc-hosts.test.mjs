import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure'
import { requests, signalEvent, rtcCatalog } from '../apps/web/rtc-hosts.js'
const topic = 'openread-rtc-v1'
test('Rust presence and answers require fresh signatures and the right topic or recipient', () => {
  const key = generateSecretKey()
  const me = getPublicKey(generateSecretKey())
  const now = Math.floor(Date.now() / 1000)
  const event = (opts = {}) =>
    finalizeEvent({ kind: 20744, tags: [['t', topic]], content: '', created_at: now, ...opts }, key)
  const parse = (e) => signalEvent(JSON.stringify(['EVENT', topic, e]), me)
  assert.equal(parse(event()).pubkey, getPublicKey(key))
  for (const e of [
    event({ created_at: now - 60 }),
    event({ created_at: now + 60 }),
    event({ tags: [['t', 'other']] }),
    { ...event(), sig: '0'.repeat(128) },
    event({ kind: 20746, tags: [['p', getPublicKey(key)]] }),
  ])
    assert.equal(parse(e), undefined)
  assert.equal(parse(event({ kind: 20746, tags: [['p', me]] })).kind, 20746)
})
test('channel binds fragments to requests and drops canceled or oversized responses', async () => {
  const dc = { readyState: 'open', send() {} }
  const rpc = requests(dc, () => rpc.stop())
  const push = (id, flag, ...data) =>
    dc.onmessage({ data: Uint8Array.of(0, 0, 0, id, flag, ...data).buffer })
  const cancel = new AbortController()
  const a = rpc.call('piece', {}, cancel.signal),
    b = rpc.call('piece', {})
  push(2, 0, 7)
  cancel.abort()
  push(1, 1, 6)
  push(2, 1, 8)
  await assert.rejects(a)
  assert.deepEqual(await b, Uint8Array.of(7, 8))
  const ping = rpc.call('ping', {})
  push(3, 1, ...new Uint8Array(65))
  await assert.rejects(ping)
})

test('WebRTC catalog sync checks every page against the heartbeat revision', async () => {
  const revision = 'a'.repeat(64)
  const page = (index, rev = revision) =>
    new TextEncoder().encode(
      JSON.stringify({
        page: index,
        pages: 2,
        version: 2,
        revision: rev,
        books: [{ id: String(index).repeat(64), name: 'File ' + index + '.txt', size: 1 }],
      }),
    )
  const progress = () => {}
  const result = await rtcCatalog(
    async (op, args) => {
      assert.equal(op, 'catalog')
      return page(args.page)
    },
    revision,
    progress,
  )
  assert.equal(result.size, 2)
  await assert.rejects(rtcCatalog(async () => page(0, 'b'.repeat(64)), revision, progress))
  await assert.rejects(rtcCatalog(async () => page(0), revision, progress))
})
