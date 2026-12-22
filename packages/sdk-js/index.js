import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure'
import { v2 } from 'nostr-tools/nip44'
import { createReader, isDigest } from './reader.js'

export { createReader, sha256 } from './reader.js'
export const topic = 'openread-rtc-v1'
const now = () => Math.floor(Date.now() / 1000)
const length = (s) => new TextEncoder().encode(s).length

// Parse fresh JSON before verifying. Never trust a cached verification marker on an object.
export function readSignal(raw, recipient, host, allow = () => true) {
  if (typeof raw !== 'string' || raw.length > 32768 || length(raw) > 32768) return
  try {
    const frame = JSON.parse(raw)
    if (!Array.isArray(frame) || frame.length !== 3 || frame[0] !== 'EVENT' || frame[1] !== topic)
      return
    const e = frame[2]
    const tag =
      e.kind === 20744 && e.content === ''
        ? ['t', topic]
        : e.kind === 20746 && isDigest(recipient) && e.pubkey === host
          ? ['p', recipient]
          : null
    if (
      !tag ||
      !isDigest(e.pubkey) ||
      !isDigest(e.id) ||
      !Number.isSafeInteger(e.created_at) ||
      Math.abs(e.created_at - now()) > 30 ||
      typeof e.sig !== 'string' ||
      !/^[0-9a-f]{128}$/.test(e.sig) ||
      Object.keys(e).length !== 7 ||
      JSON.stringify(e.tags) !== JSON.stringify([tag])
    )
      return
    if (allow(e) && verifyEvent(e)) return e
  } catch {
    // A malformed relay frame cannot select a host.
  }
}

function checkSDP(sdp) {
  if (
    typeof sdp !== 'string' ||
    length(sdp) > 12288 ||
    (sdp.match(/^m=/gm) || []).length !== 1 ||
    !/^m=application [0-9]+ UDP\/DTLS\/SCTP webrtc-datachannel\r?$/m.test(sdp) ||
    (sdp.match(/^a=candidate:/gm) || []).length > 32
  )
    throw Error('Invalid data channel SDP')
  return sdp
}

export function openAnswer(event, offer, key) {
  const answer = JSON.parse(v2.decrypt(event.content, key))
  if (answer.offer !== offer) throw Error('Unrelated offer')
  checkSDP(answer.sdp)
  return answer
}

// One explicitly selected relay and one ephemeral session. No implicit ICE servers.
export async function connect({
  relay,
  hostKey,
  signal,
  createPeer = () => new RTCPeerConnection({ iceServers: [] }),
}) {
  signal?.throwIfAborted()
  const url = new URL(relay)
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(url.protocol === 'wss:' || (url.protocol === 'ws:' && url.hostname === '127.0.0.1'))
  )
    throw Error('Expected an approved WSS relay or loopback WS')
  if (hostKey !== undefined && !isDigest(hostKey)) throw Error('Invalid host key')

  const secret = generateSecretKey()
  const self = getPublicKey(secret)
  const socket = new WebSocket(url)
  return new Promise((resolve, reject) => {
    let pc,
      channel,
      reader,
      key,
      offer,
      host,
      ended = false
    const timer = setTimeout(() => stop(Error('Setup timeout')), 45000)
    function release() {
      clearTimeout(timer)
      socket.onclose = socket.onerror = socket.onmessage = socket.onopen = null
      socket.close()
      secret.fill(0)
      key?.fill(0)
    }
    function stop(error = Error('Disconnected')) {
      if (ended) return
      ended = true
      signal?.removeEventListener('abort', abort)
      release()
      reader?.close()
      pc?.close()
      reject(error)
    }
    const abort = () => stop(signal.reason)
    signal?.addEventListener('abort', abort, { once: true })
    socket.onerror = socket.onclose = () => stop(Error('Relay disconnected'))
    socket.onopen = () =>
      socket.send(
        JSON.stringify([
          'REQ',
          topic,
          { kinds: [20744], '#t': [topic], since: now() - 30 },
          { kinds: [20746], '#p': [self], since: now() - 30 },
        ]),
      )
    let windowStart = performance.now(),
      announcements = 0,
      answers = 0
    socket.onmessage = async ({ data }) => {
      if (performance.now() - windowStart >= 5000) {
        windowStart = performance.now()
        announcements = answers = 0
      }
      const e = readSignal(data, self, host, (event) => {
        if (event.kind === 20744)
          return !host && (!hostKey || event.pubkey === hostKey) && ++announcements <= 48
        return offer && ++answers <= 16
      })
      if (!e || ended) return
      try {
        if (e.kind === 20746) {
          let answer
          try {
            answer = openAnswer(e, offer, key)
          } catch {
            return
          }
          offer = null
          channel.onopen = () => {
            if (ended) return
            release()
            reader = createReader(channel, answer, stop)
            resolve(reader)
          }
          await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
          return
        }
        host = e.pubkey
        key = v2.utils.getConversationKey(secret, host)
        pc = createPeer()
        pc.onconnectionstatechange = () => {
          if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) stop()
        }
        channel = pc.createDataChannel(topic)
        channel.onerror = channel.onclose = () => stop()
        const send = () => {
          if (ended || pc.iceGatheringState !== 'complete' || offer) return
          pc.onicegatheringstatechange = null
          try {
            const content = v2.encrypt(checkSDP(pc.localDescription.sdp), key)
            const event = finalizeEvent(
              { kind: 20745, created_at: now(), tags: [['p', host]], content },
              secret,
            )
            offer = event.id
            socket.send(JSON.stringify(['EVENT', event]))
          } catch (error) {
            stop(error)
          }
        }
        await pc.setLocalDescription(await pc.createOffer())
        pc.onicegatheringstatechange = send
        send()
      } catch (error) {
        stop(error)
      }
    }
  })
}
