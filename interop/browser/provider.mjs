// A single-session, synthetic source for the native RTC binding. No file input.
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure'
import { v2 } from 'nostr-tools/nip44'
import { chromium } from 'playwright-core'
import { WebSocket } from 'ws'

const topic = 'openread-rtc-v1'
const now = () => Math.floor(Date.now() / 1000)
const hash = (data) => createHash('sha256').update(data).digest('hex')
const chunk = 262144
const bytes = Buffer.alloc(524325, 'Synthetic garden.\n')
const row = {
  id: hash(bytes),
  size: bytes.length,
  name: 'orchard.txt',
  title: 'Vườn độc lập',
  edition: { isbn: '9780306406157' },
}
const parts = Array.from({ length: Math.ceil(row.size / chunk) }, (_, i) =>
  hash(bytes.subarray(i * chunk, (i + 1) * chunk)),
)
const fold = (value) =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replaceAll('đ', 'd')
    .replace(/([aeiouy])[\u0300\u0301\u0302\u0303\u0306\u0309\u031b\u0323]+/gu, '$1')
    .normalize('NFC')
const fields = [row.name, row.title, row.edition.isbn]
const revision = hash(
  Buffer.concat([
    Buffer.from(row.id + row.name + '\0\0' + row.title + '\0'),
    Buffer.of(255),
    Buffer.from(JSON.stringify(row.edition) + '\0'),
  ]),
)
const json = (value) => Buffer.from(JSON.stringify(value))

export function syntheticListing() {
  let sharing = true
  return {
    withdraw() {
      sharing = false
    },
    reply({ op, query, id, index }) {
      if (op === 'ping') return Buffer.from(sharing ? revision : hash(''))
      if (['lookup', 'search2', 'search'].includes(op)) {
        if (
          typeof query !== 'string' ||
          query !== query.trim() ||
          /[\p{Cc}]/u.test(query) ||
          [...query].length < 3 ||
          [...query].length > 192
        )
          return null
        const q = query.toLowerCase()
        const match = /^[0-9a-f]{64}$/.test(q)
          ? q === row.id
          : op === 'search'
            ? fields.some((f) => f.toLowerCase().includes(q))
            : q.replace(/[ -]/g, '') === '0306406152' ||
              q.replace(/[ -]/g, '') === row.edition.isbn ||
              fold(q)
                .split(/[\s\uFEFF]+/u)
                .every((term) => fields.some((f) => fold(f).includes(term)))
        return json(sharing && match ? [row] : [])
      }
      if (!sharing || id !== row.id) return null
      if (op === 'manifest') return json({ ...row, parts })
      if (op === 'piece' && Number.isInteger(index) && index >= 0 && index < parts.length)
        return bytes.subarray(index * chunk, (index + 1) * chunk)
      return null
    },
  }
}

// The browser owns ICE, DTLS and SCTP. The provider owns every application reply.
async function answer({ sdp, topic }) {
  const pc = new globalThis.RTCPeerConnection({ iceServers: [] })
  let used = false
  pc.ondatachannel = ({ channel }) => {
    if (
      used ||
      channel.label !== topic ||
      !channel.ordered ||
      channel.maxRetransmits != null ||
      channel.maxPacketLifeTime != null
    )
      return pc.close()
    used = true
    let idle
    const reset = () => {
      clearTimeout(idle)
      idle = setTimeout(() => pc.close(), 35000)
    }
    reset()
    let sending = false
    const queue = []
    channel.onmessage = async ({ data }) => {
      reset()
      if (
        typeof data !== 'string' ||
        new TextEncoder().encode(data).length > 2048 ||
        queue.length >= 12
      )
        return pc.close()
      queue.push(data)
      if (sending) return
      sending = true
      try {
        while (queue.length) {
          const request = JSON.parse(queue.shift())
          if (!Number.isInteger(request.seq) || request.seq < 0 || request.seq > 0xffffffff)
            throw Error('sequence')
          const result = await globalThis.reply(request)
          const raw = result === null ? new Uint8Array() : Uint8Array.fromBase64(result)
          for (let pos = 0; pos < raw.length || pos === 0; pos += 16379) {
            if (channel.bufferedAmount > 524288) throw Error('send queue')
            const part = raw.subarray(pos, pos + 16379)
            const frame = new Uint8Array(part.length + 5)
            new DataView(frame.buffer).setUint32(0, request.seq)
            frame[4] = result === null ? 2 : Number(pos + part.length === raw.length)
            frame.set(part, 5)
            channel.send(frame)
          }
        }
      } catch {
        pc.close()
      } finally {
        sending = false
      }
    }
  }
  await pc.setRemoteDescription({ type: 'offer', sdp })
  const gathered = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('no loopback candidate')), 8000)
    pc.onicecandidate = ({ candidate }) => {
      if (candidate?.address === '127.0.0.1' && candidate.protocol === 'udp') {
        clearTimeout(timer)
        resolve()
      }
    }
  })
  await pc.setLocalDescription(await pc.createAnswer())
  await gathered
  return pc.localDescription.sdp
}

export async function serveSynthetic(url) {
  if (!/^ws:\/\/127\.0\.0\.1:\d+$/.test(url)) throw Error('local fixture only')
  const listing = syntheticListing()
  const secret = generateSecretKey(),
    key = getPublicKey(secret)
  const browser = await chromium.launch({
    channel: 'chrome',
    args: [
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--allow-loopback-in-peer-connection',
      '--use-fake-device-for-media-stream',
    ],
  })
  let ws,
    timer,
    accepted = false
  const close = async () => {
    clearInterval(timer)
    ws?.close()
    await browser.close()
  }
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' })
    await page.context().grantPermissions(['microphone'])
    await page.route('**/*', (r) => r.abort())
    await page.route('http://127.0.0.1/', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
    )
    await page.goto('http://127.0.0.1/')
    let second, total, queries, manifests
    await page.exposeFunction('reply', (request) => {
      if (second !== now()) {
        second = now()
        total = queries = manifests = 0
      }
      if (++total > 256 || (request.op === 'manifest' && ++manifests > 8))
        throw Error('request limit')
      if (['lookup', 'search', 'search2'].includes(request.op) && ++queries > 6) return null
      return listing.reply(request)?.toString('base64') ?? null
    })
    ws = new WebSocket(url, { maxPayload: 32768 })
    await once(ws, 'open', { signal: AbortSignal.timeout(5000) })
    const send = (kind, tag, content) =>
      ws.send(
        JSON.stringify([
          'EVENT',
          finalizeEvent({ kind, tags: [tag], content, created_at: now() }, secret),
        ]),
      )
    ws.on('message', async (packet) => {
      try {
        const [type, sub, event] = JSON.parse(packet)
        if (
          accepted ||
          type !== 'EVENT' ||
          sub !== 'offers' ||
          event.kind !== 20745 ||
          !Number.isSafeInteger(event.created_at) ||
          Math.abs(now() - event.created_at) > 30 ||
          JSON.stringify(event.tags) !== JSON.stringify([['p', key]]) ||
          !verifyEvent(event)
        )
          return
        const shared = v2.utils.getConversationKey(secret, event.pubkey)
        const sdp = v2.decrypt(event.content, shared)
        const candidates = sdp.match(/^a=candidate:.+$/gm) ?? []
        if (
          Buffer.byteLength(sdp) > 12288 ||
          sdp.match(/^m=/gm)?.length !== 1 ||
          !/^m=application .*webrtc-datachannel$/m.test(sdp) ||
          !candidates.length ||
          candidates.length > 32 ||
          !candidates.every((line) => line.split(' ')[4] === '127.0.0.1')
        )
          return
        accepted = true
        clearInterval(timer)
        const local = await page.evaluate(answer, { sdp, topic })
        const body = { offer: event.id, sdp: local, upp: 1, pieceSlots: 1, textSearch: 1 }
        send(20746, ['p', event.pubkey], v2.encrypt(JSON.stringify(body), shared))
      } catch (error) {
        console.error(error.message)
        ws.close()
      }
    })
    ws.send(JSON.stringify(['REQ', 'offers', { kinds: [20745], '#p': [key] }]))
    function announce() {
      if (!accepted && ws.readyState === 1) send(20744, ['t', topic], '')
    }
    timer = setInterval(announce, 15000)
    return { announce, close, withdraw: listing.withdraw }
  } catch (error) {
    await close()
    throw error
  }
}
