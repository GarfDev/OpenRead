// One-peer loopback carrier. stdin/stdout carry one base64 action frame per line.
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID, webcrypto } from 'node:crypto'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { p256 } from '@noble/curves/nist.js'
import { finalizeEvent, generateSecretKey, verifyEvent } from 'nostr-tools/pure'
import { chromium } from 'playwright-core'
import WebSocket from 'ws'

const app = 'openread-p2p-v3'
const room = 'community'
const json = JSON.stringify
const hash = (s) => createHash('sha256').update(s).digest()
const encode = (b) => Buffer.from(b).toString('base64url')
const decode = (s) => {
  const b = Buffer.from(s, 'base64url')
  assert.equal(encode(b), s)
  return b
}
const path = json(['Trystero', app, room])
const roomKey = hash(json(['trystero:room-aes:v3', app, room]))
function topic(id) {
  const tag = encode(hash(id ? json([path, id]) : path))
  let v = 2166136261
  for (const c of tag) v = Math.imul(v ^ c.charCodeAt(0), 16777619)
  return [tag, 20000 + ((v >>> 0) % 10000)]
}
const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
function derive(key, user = false) {
  const prefix = user ? 'trystero:uid:v1:' : 'trystero:pid:v1:'
  let n = BigInt('0x' + hash(prefix + key).toString('hex'))
  let s = ''
  while (s.length < (user ? 22 : 20)) {
    s = alphabet[Number(n % 62n)] + s
    n /= 62n
  }
  return s
}
function identity(user) {
  const { secretKey } = p256.keygen()
  const raw = p256.getPublicKey(secretKey, false)
  const key = encode(raw.slice(1, 33)) + '.' + encode(raw.slice(33))
  return { key, id: derive(key, user), sign: (bytes) => encode(p256.sign(bytes, secretKey, ecdsa)) }
}
const ecdsa = { prehash: true, lowS: true, format: 'compact' }
function publicKey(key) {
  assert.match(key, /^[\w-]{43}\.[\w-]{43}$/)
  return Buffer.concat([Buffer.from([4]), ...key.split('.').map(decode)])
}
const fingerprints = (sdp) =>
  [
    ...new Set(
      Array.from(sdp.matchAll(/^a=fingerprint:([^\r\n]+)/gm), (m) => m[1].trim().toLowerCase()),
    ),
  ].sort()
function handshake(person, endpoint, other, local, remote, send) {
  const first = endpoint.id < other
  const mine = {
    n: randomUUID(),
    dtls: fingerprints(local),
    uid: person.id,
    pk: endpoint.key,
    uk: person.key,
  }
  const expected = fingerprints(remote)
  assert(mine.dtls.length && expected.length)
  let step = first ? 2 : 1,
    proof,
    peer
  const sign = () => ({ ps: endpoint.sign(proof), us: person.sign(proof) })
  if (first) send('@_hsdata', { __trystero_id: 1, ...mine })
  return (frame) => {
    assert(
      frame[0] === 3 && frame.length >= 36 && frame.length <= 16384 && frame.readUInt16BE(34) === 0,
    )
    const name = frame.subarray(2, 34).toString().replace(/\0+$/, '')
    if (step === 4) {
      assert.equal(name, '@_hsready')
      assert(frame[1] === 0 && frame.length === 36)
      return true
    }
    assert.equal(name, '@_hsdata')
    assert.equal(frame[1], 16)
    const msg = JSON.parse(frame.subarray(36))
    assert.equal(msg.__trystero_id, step)
    if (step !== 3) {
      assert.equal(derive(msg.pk), other)
      assert.equal(derive(msg.uk, true), msg.uid)
      assert.deepEqual(msg.dtls, expected)
      assert(typeof msg.n === 'string' && msg.n.length >= 16)
      peer = msg
      const [a, b] = first ? [mine, peer] : [peer, mine]
      proof = Buffer.from(
        json([
          'trystero:id-hs:v2',
          app,
          room,
          ...[other, endpoint.id].sort(),
          a.n,
          b.n,
          a.dtls,
          b.dtls,
          a.uid,
          b.uid,
        ]),
      )
    }
    if (step === 1) {
      send('@_hsdata', { __trystero_id: 2, ...mine, ...sign() })
      step = 3
      return false
    }
    assert(p256.verify(decode(msg.ps), proof, publicKey(peer.pk), ecdsa))
    assert(p256.verify(decode(msg.us), proof, publicKey(peer.uk), ecdsa))
    if (step === 2) send('@_hsdata', { __trystero_id: 3, ...sign() })
    send('@_hsready', '')
    step = 4
    return false
  }
}

// Only the browser owns ICE and DTLS. No browser library supplies room signaling.
function webRTC() {
  const pc = new globalThis.RTCPeerConnection({ iceServers: [] })
  const pending = []
  let channel
  function bind(dc) {
    if (
      channel ||
      dc.label !== 'data' ||
      !dc.ordered ||
      dc.maxRetransmits !== null ||
      dc.maxPacketLifeTime !== null
    )
      return pc.close()
    channel = dc
    channel.binaryType = 'arraybuffer'
    channel.onopen = () => globalThis.opened(pc.localDescription.sdp, pc.remoteDescription.sdp)
    globalThis.icePair = async () => {
      const stats = await pc.getStats()
      const transport = [...stats.values()].find(
        (r) => r.type === 'transport' && r.selectedCandidatePairId,
      )
      const pair = stats.get(transport?.selectedCandidatePairId)
      const ice = [pair?.localCandidateId, pair?.remoteCandidateId].map(
        (k) => stats.get(k)?.candidateType,
      )
      return ice
    }
    channel.onmessage = ({ data }) =>
      globalThis.packet(btoa(String.fromCharCode(...new Uint8Array(data))))
    channel.onclose = () => globalThis.disconnected()
  }
  pc.ondatachannel = (e) => bind(e.channel)
  pc.onicecandidate = ({ candidate }) => {
    if (candidate && candidate.address === '127.0.0.1') globalThis.trickle(candidate.toJSON())
  }
  globalThis.writeFrame = (data) =>
    channel.send(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)))
  globalThis.negotiate = async ({ type, sdp }) => {
    if (type === 'candidate') {
      const c = JSON.parse(sdp)
      if (!pc.remoteDescription) pending.push(c)
      else await pc.addIceCandidate(c)
      return
    }
    if (type === 'start') bind(pc.createDataChannel('data'))
    else {
      await pc.setRemoteDescription({ type, sdp })
      for (const c of pending.splice(0)) await pc.addIceCandidate(c)
      if (type === 'answer') return
    }
    await pc.setLocalDescription()
    return pc.localDescription.toJSON()
  }
}

export async function run(url, endpoint) {
  assert.match(url, /^ws:\/\/127\.0\.0\.1:[0-9]+(\/[-a-z0-9]*)?$/)
  const browser = await chromium.launch({
    channel: 'chrome',
    args: [
      '--disable-background-networking',
      '--allow-loopback-in-peer-connection',
      '--use-fake-device-for-media-stream',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  })
  const done = Promise.withResolvers()
  let queue = Promise.resolve()
  const enqueue = (fn) => {
    queue = queue.then(fn).catch(done.reject)
  }
  const timer = setTimeout(() => done.reject(Error('rendezvous timeout')), 23000)
  let socket, deadline
  try {
    const page = await browser.newPage()
    await page.context().grantPermissions(['microphone', 'local-network-access'])
    await page.goto(new URL('./blank.html', import.meta.url).href)
    const me = identity(false),
      user = identity(true),
      signer = generateSecretKey()
    const key = await webcrypto.subtle.importKey('raw', roomKey, 'AES-GCM', false, [
      'encrypt',
      'decrypt',
    ])
    const [root, rk] = topic(),
      [inbox, dk] = topic(me.id)
    const sub = randomUUID()
    const now = () => Math.floor(Date.now() / 1000)
    const post = (dest, msg) => {
      const [tag, kind] = topic(dest)
      const event = finalizeEvent(
        { tags: [['x', tag]], kind, created_at: now(), content: json({ peerId: me.id, ...msg }) },
        signer,
      )
      socket.send(json(['EVENT', event]))
      return event
    }
    let hello,
      remote,
      owner,
      oid,
      ready = false,
      verify
    const signal = async (type, sdp) => {
      const iv = randomBytes(12)
      const ct = await webcrypto.subtle.encrypt(bytes(type, me.id, iv, oid), key, Buffer.from(sdp))
      post(remote, { offerId: oid, [type]: encode(Buffer.concat([iv, Buffer.from(ct)])) })
    }
    const negotiate = async (type, sdp) => {
      const reply = await page.evaluate((arg) => globalThis.negotiate(arg), { type, sdp })
      if (reply) await signal(reply.type, reply.sdp)
    }
    const write = (buf) => page.evaluate((b) => globalThis.writeFrame(b), buf.toString('base64'))
    const control = (name, data) => {
      const header = Buffer.alloc(36)
      header[0] = 3
      header[1] = data === '' ? 0 : 16
      header.write(name, 2)
      const buf = Buffer.concat([header, Buffer.from(data === '' ? '' : json(data))])
      enqueue(() => write(buf))
    }
    await page.exposeFunction('trickle', (c) => enqueue(() => signal('candidate', json(c))))
    await page.exposeFunction('opened', (l, r) =>
      enqueue(() => {
        deadline = setTimeout(() => done.reject(Error('handshake timeout')), 10000)
        verify = handshake(user, me, remote, l, r, control)
      }),
    )
    await page.exposeFunction('disconnected', () => done.reject(Error('channel closed')))
    await page.exposeFunction('packet', (data) =>
      enqueue(async () => {
        if (ready && endpoint) return endpoint.receive(Buffer.from(data, 'base64'))
        if (ready) return void process.stdout.write(data + '\n')
        if (!verify(Buffer.from(data, 'base64'))) return
        ready = true
        clearTimeout(deadline)
        clearTimeout(timer)
        const ice = await page.evaluate(() => globalThis.icePair())
        console.error(
          'Verified both identities and SDP fingerprints, mutually ready. ICE',
          ice.join('/'),
        )
        if (endpoint) {
          // The application must be able to await replies while packets keep flowing.
          endpoint.start(remote, write).then(done.resolve, done.reject)
        } else process.stdout.write('READY\n')
      }),
    )
    await page.evaluate(webRTC)
    const seen = new Set()
    socket = new WebSocket(url, { maxPayload: 150000, perMessageDeflate: false })
    socket.on('error', done.reject)
    socket.on('open', () => {
      socket.send(json(['REQ', sub, { kinds: [rk, dk], '#x': [root, inbox], since: now() - 60 }]))
      hello = post(null, { hello: true, nonce: 'or1:' + randomBytes(12).toString('hex') })
    })
    socket.on('message', (b) =>
      enqueue(async () => {
        if (ready) return
        const [op, s, e] = JSON.parse(b)
        if (op !== 'EVENT' || s !== sub || e.pubkey === hello.pubkey || seen.has(e.id)) return
        if (e.kind !== dk || json(e.tags) !== json([['x', inbox]]) || e.content.length > 131072)
          return
        if (
          !Number.isSafeInteger(e.created_at) ||
          e.created_at < now() - 60 ||
          e.created_at > now() + 30 ||
          !verifyEvent(e)
        )
          return
        if (seen.size >= 256) throw Error('signal limit')
        seen.add(e.id)
        const m = JSON.parse(e.content)
        if (!/^[a-zA-Z0-9]{20}$/.test(m.peerId) || m.peerId === me.id) return
        if (!remote) {
          const response =
            Object.keys(m).length === 2 &&
            m.response === hello.id &&
            hello.created_at >= now() - 5 &&
            e.created_at >= now() - 5 &&
            e.created_at <= now() + 2
          const ping = Object.keys(m).length === 1
          if (!response && !ping && !m.offer) return
          remote = m.peerId
          owner = e.pubkey
          console.error(
            'Discovery',
            response ? 'signed response' : ping ? 'direct ping' : 'inbound offer',
          )
          if (!m.offer) {
            oid = randomBytes(6).toString('hex')
            return negotiate('start')
          }
          oid = m.offerId
          assert.match(oid, /^[\w.~:!-]{1,64}$/)
        }
        if (m.peerId !== remote || e.pubkey !== owner || m.offerId !== oid) return
        const type = ['offer', 'answer', 'candidate'].find((k) => typeof m[k] === 'string')
        if (
          !type ||
          Object.keys(m).length !== 3 ||
          m[type].length > (type === 'candidate' ? 4096 : 65536)
        )
          return
        await negotiate(type, await unpack(key, type, remote, oid, m[type]))
      }),
    )
    if (!endpoint) {
      const input = createInterface({ input: process.stdin })
      input.on('line', (line) => enqueue(() => write(Buffer.from(line, 'base64'))))
      input.on('close', done.resolve)
    }
    await done.promise
  } finally {
    clearTimeout(timer)
    clearTimeout(deadline)
    socket?.terminate()
    await browser.close()
  }
}
const bytes = (field, sender, iv, oid) => ({
  name: 'AES-GCM',
  iv,
  additionalData: Buffer.from([field, sender, oid].join('|')),
})

export async function unpack(key, type, peer, oid, input) {
  const packed = decode(input)
  const raw = await webcrypto.subtle.decrypt(
    bytes(type, peer, packed.subarray(0, 12), oid),
    key,
    packed.subarray(12),
  )
  return Buffer.from(raw).toString()
}
export { topic, roomKey, derive }
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  await run(process.argv[2])
