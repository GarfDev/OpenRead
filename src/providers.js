import { closestProviders, lookupProviders } from './provider-lookup.js'
import { createProviderSigner, readProvider } from './provider-records.js'
import { goodHash } from './swarm.js'

// All records stay on the data channel. A referral can reorder known dials,
// never supply an endpoint, a book listing or a piece source.
export function createProviders({ session, direct, community, snapshot, volunteering }) {
  const put = session.makeAction('providerPut')
  const find = session.makeAction('providerGet', { kind: 'request' })
  const shutdown = new AbortController()
  const received = new Map()
  const published = new Map()
  const waiting = new Set()
  let signer, timer, refresh, second, checks, requests
  const contacts = (exclude) => {
    const list = []
    for (const [peerId, p] of direct)
      if (peerId !== exclude && p.providerKey) list.push({ peerId, key: p.providerKey })
    return list
  }
  function budget() {
    const now = Math.floor(performance.now() / 1000)
    if (second !== now) {
      second = now
      checks = 64
      requests = 32
    }
  }
  function publish() {
    timer = null
    clearTimeout(refresh)
    if (!signer || shutdown.signal.aborted) return
    const { books, extra } = snapshot()
    const ids = new Set(volunteering() ? [...books, ...extra].map((b) => b.id) : [])
    const peers = contacts()
    function send(event, targets) {
      for (const { peerId, key } of targets)
        if (direct.get(peerId)?.providerKey === key)
          put.send(event, { target: peerId }).catch(() => {})
    }
    for (const [id, prev] of published) {
      if (ids.has(id)) continue
      send(signer.sign(id, false), prev.targets)
      published.delete(id)
    }
    if (!peers.length || !ids.size) return
    let next = 30000
    for (const id of ids) {
      const prev = published.get(id)
      const due = (prev?.time ?? 0) + 30000 - Date.now()
      if (
        prev &&
        due > 0 &&
        prev.targets.some((t) => direct.get(t.peerId)?.providerKey === t.key)
      ) {
        next = Math.min(next, due)
        continue
      }
      const targets = closestProviders(id, peers, 2)
      send(signer.sign(id, true), targets)
      published.set(id, { targets, time: Date.now() })
    }
    refresh = setTimeout(publish, next)
  }

  function changed() {
    for (const resolve of waiting) resolve()
    if (!timer && !shutdown.signal.aborted) timer = setTimeout(publish, 100)
  }

  put.onReceive(({ byteLength }) => byteLength <= 512)
  put.onMessage((event, { peerId }) => {
    const peer = direct.get(peerId)
    if (!volunteering() || !peer?.providerKey || event?.pubkey !== peer.providerKey) return
    budget()
    if (checks-- <= 0) return
    const record = readProvider(event)
    if (!record || record.peerId !== peerId) return
    const cache = received.get(peerId) ?? { seq: 0, items: new Map() }
    if (record.seq <= cache.seq) return
    // Reliable ordered delivery and one sequence per signer also cover withdrawals.
    cache.seq = record.seq
    if (record.available && peer.books.has(record.digest))
      cache.items.set(record.digest, { event, expires: record.expires })
    else cache.items.delete(record.digest)
    received.set(peerId, cache)
  })
  find.onReceive(({ kind, byteLength }) => byteLength <= (kind === 'request' ? 96 : 2048))
  find.onRequest(async (digest, { peerId }) => {
    if (!volunteering() || !direct.has(peerId) || !goodHash(digest)) return null
    budget()
    if (requests-- <= 0) return null
    const events = []
    for (const [id, cache] of received) {
      const item = cache.items.get(digest)
      if (id !== peerId && item && item.expires > Date.now() && direct.get(id)?.books.has(digest))
        events.push(item.event)
      if (events.length === 2) break
    }
    return { events, contacts: closestProviders(digest, contacts(peerId), 8) }
  })

  async function reach({ peerId, key }, signal) {
    if (signal.aborted || peerId === community.self()) return false
    const matches = () => direct.get(peerId)?.providerKey === key
    if (matches()) return true
    if (direct.get(peerId)?.compact !== undefined || !community.prefer(peerId, signal)) return false
    return new Promise((resolve) => {
      function check() {
        if (!signal.aborted && direct.get(peerId)?.compact === undefined) return
        signal.removeEventListener('abort', check)
        waiting.delete(check)
        resolve(!signal.aborted && matches())
      }
      waiting.add(check)
      signal.addEventListener('abort', check, { once: true })
      check()
    })
  }

  function lookup(digest, signal) {
    if (!goodHash(digest) || shutdown.signal.aborted) return Promise.resolve(false)
    const candidates = new Map()
    function current({ key, peerId }) {
      const latest = candidates.get(key)
      return (
        latest?.available &&
        latest.peerId === peerId &&
        latest.digest === digest &&
        latest.expires > Date.now() &&
        !known.has(peerId)
      )
    }
    const known = new Set([...direct].filter(([, p]) => p.books.has(digest)).map(([id]) => id))
    return lookupProviders({
      digest,
      contacts: contacts(),
      signal: AbortSignal.any([signal, shutdown.signal]),
      async probe(contact, abort) {
        if (!(await reach(contact, abort)) || abort.aborted) return
        const { peerId: target, key } = contact
        if (direct.get(target)?.providerKey !== key) return
        const reply = await find.request(digest, { target, signal: abort, timeoutMs: 1800 })
        if (
          abort.aborted ||
          direct.get(target)?.providerKey !== key ||
          !Array.isArray(reply?.events) ||
          reply.events.length > 2
        )
          return
        // Keep withdrawals across paths. A room key identifies one peer
        // for this lookup, even if a referral claims a newer sequence.
        const updates = []
        for (const event of reply.events) {
          const record = readProvider(event)
          if (!record || record.digest !== digest) continue
          const old = candidates.get(record.key)
          if (old === null) continue
          if (
            old &&
            (old.peerId !== record.peerId ||
              (old.seq === record.seq &&
                (old.available !== record.available || old.expires !== record.expires)))
          ) {
            candidates.set(record.key, null)
            continue
          }
          if (old && old.seq >= record.seq) continue
          candidates.set(record.key, record)
          updates.push(record)
        }
        const providers = updates.filter(
          (record) => candidates.get(record.key) === record && current(record),
        )
        return { providers, contacts: reply.contacts }
      },
      async confirm(contact, abort) {
        return (
          !!current(contact) &&
          (await reach(contact, abort)) &&
          !!current(contact) &&
          direct.get(contact.peerId)?.providerKey === contact.key &&
          !abort.aborted &&
          !!direct.get(contact.peerId)?.books.has(digest)
        )
      },
    })
  }
  return {
    capability() {
      const self = community.self()
      if (!self || !volunteering()) return {}
      signer ??= createProviderSigner(self)
      return { providers: 1, providerKey: signer.key }
    },
    changed,
    update(peerId, oldKey) {
      const peer = direct.get(peerId)
      if (!peer || peer.providerKey !== oldKey) received.delete(peerId)
      else {
        const items = received.get(peerId)?.items
        if (items)
          for (const [id, item] of items)
            if (!peer.books.has(id) || item.expires <= Date.now()) items.delete(id)
      }
      changed()
    },
    withdraw() {
      received.clear()
      clearTimeout(timer)
      publish()
      signer?.close()
      signer = null
    },
    lookup,
    close() {
      shutdown.abort()
      clearTimeout(timer)
      clearTimeout(refresh)
      signer?.close()
      received.clear()
      published.clear()
    },
  }
}
