import { goodHash } from './swarm.js'

const PROBES = 12
const CONFIRMS = 6
const PARALLEL = 3

// Retain only the nearest entries even when the local roster is large.
export function closestProviders(digest, contacts, limit) {
  if (!goodHash(digest) || !Array.isArray(contacts) || !Number.isSafeInteger(limit) || limit < 1)
    return []
  const target = BigInt('0x' + digest)
  const nearest = []
  for (const contact of contacts) {
    const { peerId, key } = contact ?? {}
    if (typeof peerId !== 'string' || !/^[A-Za-z0-9]{20}$/.test(peerId) || !goodHash(key)) continue
    const distance = BigInt('0x' + key) ^ target
    if (nearest.length === limit && distance >= nearest.at(-1).distance) continue
    if (nearest.some((p) => p.peerId === peerId || p.key === key)) continue
    const i = nearest.findIndex((p) => p.distance > distance)
    nearest.splice(i < 0 ? nearest.length : i, 0, { peerId, key, distance })
    if (nearest.length > limit) nearest.pop()
  }
  return nearest.map(({ peerId, key }) => ({ peerId, key }))
}

function take(queue, seen) {
  while (queue.length) {
    const contact = queue.shift()
    if (seen.has(contact.peerId) || seen.has(contact.key)) continue
    seen.add(contact.peerId)
    seen.add(contact.key)
    return contact
  }
}

// Only a direct digest check can end the lookup successfully. On a miss the
// caller can still search the full roster with its original, unmodified signal.
export async function lookupProviders({ digest, contacts, probe, confirm, signal }) {
  if (signal?.aborted) return false
  const direct = closestProviders(digest, contacts, PROBES)
  if (!direct.length) return false
  // Give one early slot to a different key range, even when all nearby
  // volunteer IDs fall in one prefix. This adds diversity, not identity.
  if (contacts.length > PROBES) {
    const other = contacts.filter((p) => goodHash(p?.key) && p.key[0] !== direct[0].key[0])
    const [alternate] = closestProviders(digest, other, 1)
    if (alternate) direct.splice(2, 0, alternate)
  }
  let referrals = []
  const providers = []
  const probed = new Set()
  const checked = new Set()
  const active = new Map()
  let probes = 0,
    checks = 0,
    checkingNow = 0

  return new Promise((resolve) => {
    const cancel = () => finish(false)
    const deadline = setTimeout(cancel, 6000)
    signal?.addEventListener('abort', cancel, { once: true })

    function finish(found) {
      clearTimeout(deadline)
      signal?.removeEventListener('abort', cancel)
      for (const [controller, timer] of active) {
        clearTimeout(timer)
        controller.abort()
      }
      active.clear()
      resolve(found)
    }

    function nextProbe() {
      if (probes >= PROBES) return
      // Alternate closer referrals with independent seeds so a chain of
      // unhelpful near keys cannot crowd out the next direct volunteer.
      return (
        (probes % 2 && take(referrals, probed)) || take(direct, probed) || take(referrals, probed)
      )
    }

    function pump() {
      while (active.size < PARALLEL) {
        // Keep one path moving even if several advertised providers stall.
        const backup = checkingNow >= PARALLEL - 1 && nextProbe()
        const provider = !backup && checks < CONFIRMS && take(providers, checked)
        if (provider) {
          checks++
          checkingNow++
          start(provider, true)
        } else {
          const next = backup || nextProbe()
          if (!next) break
          probes++
          start(next, false)
        }
      }
      if (!active.size) finish(false)
    }

    function start(contact, checking) {
      const controller = new AbortController()
      const timer = setTimeout(
        () => {
          controller.abort()
          done()
        },
        checking ? 3000 : 2000,
      )
      active.set(controller, timer)
      function done(reply) {
        if (!active.delete(controller)) return
        clearTimeout(timer)
        if (checking) {
          checkingNow--
          if (reply === true) return finish(true)
        } else {
          // Bound the raw prefix before sorting, including invalid entries.
          if (Array.isArray(reply?.contacts))
            referrals = closestProviders(
              digest,
              [...referrals, ...reply.contacts.slice(0, 8)],
              PROBES,
            )
          if (Array.isArray(reply?.providers))
            providers.push(...closestProviders(digest, reply.providers.slice(0, 2), 2))
        }
        pump()
      }
      const send = checking ? confirm : probe
      Promise.resolve()
        .then(() => !controller.signal.aborted && send(contact, controller.signal))
        .then(done, () => done())
    }

    pump()
  })
}
