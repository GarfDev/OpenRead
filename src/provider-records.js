import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure'
import { goodHash } from './swarm.js'

const kind = 20747
const validPeer = (id) => typeof id === 'string' && /^[0-9A-Za-z]{20}$/.test(id)
const payload = (peerId, digest, available, seq) =>
  JSON.stringify(['openread-provider-v1', peerId, digest, available, seq])

export function createProviderSigner(peerId) {
  if (!validPeer(peerId)) throw TypeError('Invalid peer ID')
  let secret = generateSecretKey()
  let seq = 0
  return {
    key: getPublicKey(secret),
    sign(digest, available) {
      if (!secret || !Number.isSafeInteger(seq + 1)) throw Error('Provider signer unavailable')
      if (!goodHash(digest) || typeof available !== 'boolean') throw TypeError('Invalid provider')
      return finalizeEvent(
        {
          kind,
          created_at: Math.floor(Date.now() / 1000),
          tags: [],
          content: payload(peerId, digest, available, ++seq),
        },
        secret,
      )
    },
    close() {
      secret?.fill(0)
      secret = null
    },
  }
}

export function readProvider(event) {
  try {
    if (
      !event ||
      Object.getPrototypeOf(event) !== Object.prototype ||
      Object.keys(event).length !== 7
    )
      return null
    const { created_at, tags, content, pubkey: key, id, sig } = event
    if (!Number.isSafeInteger(created_at)) return null
    const now = Date.now()
    const expires = (created_at + 60) * 1000
    if (
      event.kind !== kind ||
      created_at * 1000 > now + 5000 ||
      expires <= now ||
      !Array.isArray(tags) ||
      tags.length !== 0 ||
      typeof content !== 'string' ||
      content.length > 137 || // Longest v1 tuple with false and a 16-digit sequence.
      !goodHash(key) ||
      !goodHash(id) ||
      typeof sig !== 'string' ||
      !/^[a-f0-9]{128}$/.test(sig)
    )
      return null
    const [, peerId, digest, available, seq] = JSON.parse(content)
    if (
      !validPeer(peerId) ||
      !goodHash(digest) ||
      typeof available !== 'boolean' ||
      !Number.isSafeInteger(seq) ||
      seq < 1 ||
      content !== payload(peerId, digest, available, seq)
    )
      return null
    // nostr-tools caches verification on the event, even if its fields later change.
    if (!verifyEvent({ kind, created_at, tags: [], content, pubkey: key, id, sig })) return null
    return { peerId, key, digest, available, seq, expires }
  } catch {
    return null
  }
}
