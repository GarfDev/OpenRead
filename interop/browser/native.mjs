// Rust WebRTC transport v1, written against PROTOCOL.md. One request at a time.
import { networkInterfaces } from 'node:os'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { once, on } from 'node:events'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure'
import { v2 } from 'nostr-tools/nip44'
import { WebSocket } from 'ws'

export const refused = Symbol('wire error frame')
const topic = 'openread-rtc-v1'
const now = () => Math.floor(Date.now() / 1000)

async function receive(socket, subscription, kind, tag, signer) {
  const signal = AbortSignal.timeout(20000)
  for await (const [packet] of on(socket, 'message', { signal })) {
    const [type, sub, event] = JSON.parse(packet)
    if (type !== 'EVENT' || sub !== subscription) continue
    assert.equal(event.kind, kind)
    assert.deepEqual(event.tags, [tag])
    assert(Number.isInteger(event.created_at) && Math.abs(event.created_at - now()) <= 30)
    if (signer) assert.equal(event.pubkey, signer)
    assert(verifyEvent(event))
    return event
  }
  throw Error('Relay closed')
}

export async function connect(page, relay) {
  const secret = generateSecretKey(),
    key = getPublicKey(secret)
  assert.match(relay, /^ws:\/\/127\.0\.0\.1:\d+$/)
  const socket = new WebSocket(relay, { maxPayload: 65536 })
  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
    socket.send(JSON.stringify(['REQ', 'presence', { kinds: [20744], '#t': [topic] }]))
    const presence = await receive(socket, 'presence', 20744, ['t', topic])
    assert.equal(presence.content, '')
    console.error('PASS signed 20744, fresh session')
    const shared = v2.utils.getConversationKey(secret, presence.pubkey)
    const sdp = await page.evaluate(async (label) => {
      const pc = new globalThis.RTCPeerConnection({ iceServers: [] })
      const channel = pc.createDataChannel(label, { ordered: true })
      channel.binaryType = 'arraybuffer'
      globalThis.wire = { pc, channel }
      // With sandboxed interfaces Chrome can keep gathering. Send its unedited
      // local description once a usable loopback candidate is present.
      const gathered = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('no loopback candidate')), 8000)
        pc.onicecandidate = ({ candidate }) => {
          if (candidate?.address === '127.0.0.1' && candidate.protocol === 'udp') {
            clearTimeout(timer)
            resolve()
          }
        }
      })
      await pc.setLocalDescription(await pc.createOffer())
      await gathered
      return pc.localDescription.sdp
    }, topic)
    const offer = finalizeEvent(
      {
        kind: 20745,
        created_at: now(),
        tags: [['p', presence.pubkey]],
        content: v2.encrypt(sdp, shared),
      },
      secret,
    )
    const recipient = ['p', key]
    socket.send(JSON.stringify(['REQ', 'answer', { kinds: [20746], '#p': [key] }]))
    socket.send(JSON.stringify(['EVENT', offer]))
    const answer = await receive(socket, 'answer', 20746, recipient, presence.pubkey)
    const message = JSON.parse(v2.decrypt(answer.content, shared))
    assert.equal(message.offer, offer.id)
    assert.equal(typeof message.sdp, 'string')
    const route = await page.evaluate(async (sdp) => {
      const { pc, channel } = globalThis.wire
      await pc.setRemoteDescription({ type: 'answer', sdp })
      if (channel.readyState !== 'open')
        await new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(Error('channel open timeout: ' + pc.iceConnectionState)),
            16000,
          )
          channel.onopen = () => {
            clearTimeout(timer)
            resolve()
          }
        })
      const stats = await pc.getStats()
      const transport = [...stats.values()].find(
        (s) => s.type === 'transport' && s.selectedCandidatePairId,
      )
      const pair = stats.get(transport.selectedCandidatePairId)
      if (pair.state !== 'succeeded') throw Error('ICE pair did not succeed')
      return [pair.localCandidateId, pair.remoteCandidateId].map((id) => stats.get(id).address)
    }, message.sdp)
    // The host may advertise a local interface address routed through lo0.
    for (const ip of route) {
      assert(
        Object.values(networkInterfaces())
          .flat()
          .some((n) => n.family === 'IPv4' && n.address === ip),
        'ICE selected a nonlocal IP',
      )
      if (ip === '127.0.0.1') continue
      assert.equal(process.platform, 'darwin')
      const routing = execFileSync('/sbin/route', ['-n', 'get', ip], { encoding: 'utf8' })
      assert(/interface:\s+lo0\b/.test(routing), 'expected a loopback route')
    }
    console.error('PASS signed 20745/20746, NIP-44 v2, offer ID, ordered RTC via loopback')
    return { upp: message.upp === 1, textSearch: message.textSearch === 1, request: requests(page) }
  } finally {
    socket.close()
  }
}

function requests(page) {
  let seq = 0
  return async (op, params = {}) => {
    const limit = op === 'piece' ? 262144 : op === 'ping' ? 64 : 96 * 1024
    const body = JSON.stringify({ op, seq: ++seq, ...params })
    assert(Buffer.byteLength(body) <= 2048)
    const response = await page.evaluate(
      ({ seq, body, limit }) =>
        new Promise((resolve, reject) => {
          const { channel } = globalThis.wire
          const bytes = new Uint8Array(limit)
          let used = 0
          const timer = setTimeout(() => reject(Error('request timeout')), 12000)
          channel.onmessage = ({ data }) => {
            if (!(data instanceof ArrayBuffer) || data.byteLength < 5 || data.byteLength > 16384)
              return reject(Error('invalid frame size'))
            const frame = new DataView(data),
              flag = frame.getUint8(4)
            if (frame.getUint32(0) !== seq || flag > 2 || used + data.byteLength - 5 > limit)
              return reject(Error('invalid sequence, flag or payload size'))
            bytes.set(new Uint8Array(data, 5), used)
            used += data.byteLength - 5
            if (flag !== 0) {
              if (flag === 2 && used > 0) return reject(Error('unexpected bytes on denial'))
              clearTimeout(timer)
              channel.onmessage = null
              resolve(flag === 2 ? null : bytes.subarray(0, used).toBase64())
            }
          }
          channel.send(body)
        }),
      { seq, body, limit },
    )
    if (response === null) return refused
    const bytes = Buffer.from(response, 'base64')
    if (op === 'piece') return bytes
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return op === 'ping' ? text : JSON.parse(text)
  }
}
