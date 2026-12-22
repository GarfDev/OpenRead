import { getEventHash, verifyEvent } from 'nostr-tools/pure'
import { goodHash } from './swarm.js'

export const stopKind = 30478

// The signature is only exchanged over RTC. Hashing the public file digest or
// event ID instead would allow a relay to test guesses from a known catalog.
export function listingTag({ pubkey, sig }) {
  return getEventHash({ pubkey, created_at: 0, kind: stopKind, tags: [], content: sig })
}

export function stopTags(tag, time) {
  return [
    ['d', tag],
    ['t', 'openread-stop-v1'],
    ['expiration', String(time + 60)],
  ]
}

function readStop(event) {
  if (!event || typeof event !== 'object' || Object.keys(event).length !== 7) return
  const { id, sig, pubkey, created_at: time, kind, content, tags } = event
  const tag = tags?.[0]?.[1]
  if (
    kind !== stopKind ||
    !Number.isSafeInteger(time) ||
    time * 1000 > Date.now() + 5000 ||
    (time + 60) * 1000 <= Date.now() ||
    content !== '' ||
    !goodHash(pubkey) ||
    !goodHash(id) ||
    !goodHash(tag) ||
    typeof sig !== 'string' ||
    !/^[a-f0-9]{128}$/.test(sig) ||
    !Array.isArray(tags) ||
    tags.length !== 3
  )
    return
  const expected = stopTags(tag, time)
  for (const [i, [name, value]] of expected.entries()) {
    const part = tags[i]
    if (!Array.isArray(part) || part.length !== 2 || part[0] !== name || part[1] !== value) return
  }
  // Verify a fresh object. The input may carry a cached validation result.
  if (verifyEvent({ id, sig, pubkey, created_at: time, kind, content, tags: expected }))
    return { key: pubkey + tag, expires: (time + 60) * 1000 }
}

export function createListingStops() {
  const floors = new Map()
  const notices = new Map()
  const scope = (r) => r.key + r.peerId + r.digest

  function store(map, key, item) {
    if (map.size >= 1024 && !map.has(key)) {
      for (const [id, entry] of map) if (entry.expires <= Date.now()) map.delete(id)
      if (map.size >= 1024) return false
    }
    map.set(key, item)
    return true
  }

  return {
    // A relay notice may arrive before the listing or via several relays.
    notice(event) {
      const notice = readStop(event)
      if (!notice || notices.has(notice.key)) return false
      return store(notices, notice.key, notice)
    },
    // Only pass results of readProvider. Sequence numbers belong to the
    // signer, not to a book shared independently by several people.
    withdraw(record) {
      if (record.available) return false
      const key = scope(record)
      const old = floors.get(key)
      if (old && old.seq >= record.seq && old.expires > Date.now()) return false
      return store(floors, key, record)
    },
    permits(event, record) {
      if (!record?.available || record.expires <= Date.now()) return false
      const floor = floors.get(scope(record))
      if (floor && floor.expires > Date.now() && record.seq <= floor.seq) return false
      const stop = notices.get(record.key + listingTag(event))
      return !stop || stop.expires <= Date.now()
    },
    clear() {
      floors.clear()
      notices.clear()
    },
  }
}
