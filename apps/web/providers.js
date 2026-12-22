import { closestProviders, lookupProviders } from './provider-lookup.js'
import { createProviderSigner, readProvider } from './provider-records.js'
import { createListingStops } from './listing-stops.js'
import { createIndexPages } from './index-pages.js'
import { chooseTerm } from './text-index.js'
import { matchesBook } from './library.js'
import { goodHash, summary } from './swarm.js'

// All records stay on the data channel. A referral can reorder known dials,
// never supply an endpoint, a book listing or a piece source.
export function createProviders({
  session,
  direct,
  community,
  snapshot,
  volunteering,
  settings,
  onPages,
  conserving,
}) {
  const put = session.makeAction('providerPut')
  const find = session.makeAction('providerGet', { kind: 'request' })
  const shutdown = new AbortController()
  const received = new Map()
  const published = new Map()
  const waiting = new Set()
  const stops = createListingStops()
  let signer, timer, refresh, second, checks, requests, notifications
  const limits = new Map()
  const outstanding = new Map()
  let retry
  // Only replay our own opt-in withdrawals. Keep the original signature and
  // expiry across a handoff. An unavailable relay never blocks local removal.
  function flush() {
    retry = null
    if (shutdown.signal.aborted) return
    let count = 0
    for (const [id, item] of outstanding) {
      if ((item.event.created_at + 60) * 1000 <= Date.now()) {
        outstanding.delete(id)
        continue
      }
      if (item.due > Date.now() || ++count > 25) continue
      if (community.publishStop?.(item.event)) item.due = Date.now() + 5500
    }
    if (outstanding.size) {
      retry = setTimeout(flush, 1100)
      retry.unref?.()
    }
  }
  const pages =
    settings &&
    createIndexPages({
      session,
      direct,
      snapshot,
      self: community.self,
      settings,
      proof: (digest) => published.get(digest)?.events.at(-1),
      signPage: (hash) => signer?.signPage(hash),
      permits: stops.permits,
      changed: onPages,
      conserving,
    })
  const unwatch = community.watchStops?.((event) => {
    if (shutdown.signal.aborted) return
    budget()
    if (notifications-- > 0 && stops.notice(event)) pages?.changed()
  })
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
      notifications = 128
      limits.clear()
    }
  }
  function spend(peerId, kind) {
    budget()
    const local = limits.get(peerId) ?? { checks: 50, requests: 8 }
    if (local[kind] <= 0 || (kind === 'checks' ? checks-- : requests--) <= 0) return false
    local[kind]--
    limits.set(peerId, local)
    return true
  }
  function invalidate(prev) {
    if (!prev.shared) return
    for (const event of prev.events) {
      if (
        (event.created_at + 60) * 1000 <= Date.now() ||
        event.created_at * 1000 > Date.now() + 5000
      )
        continue
      const stop = signer.stop(event)
      if (outstanding.size >= 200) outstanding.delete(outstanding.keys().next().value)
      outstanding.set(stop.id, { event: stop, due: 0 })
    }
  }
  function publish() {
    timer = null
    clearTimeout(refresh)
    if (shutdown.signal.aborted) return
    if (!signer) return pages?.changed()
    const shared = settings?.().publish === true
    const { books, extra } = snapshot()
    const listings = new Map(
      volunteering()
        ? [...books, ...extra].map((b) => [b.id, shared ? JSON.stringify(summary(b)) : ''])
        : [],
    )
    const peers = contacts()
    function send(event, targets) {
      for (const { peerId, key } of targets)
        if (direct.get(peerId)?.providerKey === key)
          put.send(event, { target: peerId }).catch(() => {})
    }
    for (const [id, prev] of published) {
      if (listings.get(id) === prev.listing) continue
      invalidate(prev)
      send(signer.sign(id, false), prev.targets)
      published.delete(id)
    }
    if (outstanding.size && !retry) flush()
    if (!listings.size || (!peers.length && !shared)) return pages?.changed()
    let next = 30000
    for (const [id, listing] of listings) {
      const prev = published.get(id)
      const due = (prev?.time ?? 0) + 30000 - Date.now()
      if (
        prev &&
        due > 0 &&
        (!peers.length || prev.targets.some((t) => direct.get(t.peerId)?.providerKey === t.key))
      ) {
        next = Math.min(next, due)
        continue
      }
      const targets = closestProviders(id, peers, 2)
      // Reuse the lease on route changes. Retain overlapping signatures so
      // withdrawing after refresh invalidates both generations on mirrors.
      if (prev && due > 0) {
        send(prev.events.at(-1), targets)
        prev.targets = targets
        next = Math.min(next, due)
        continue
      }
      const event = signer.sign(id, true)
      const events = (prev?.events ?? []).filter((e) => (e.created_at + 60) * 1000 > Date.now())
      events.push(event)
      published.set(id, { targets, events, listing, shared, time: Date.now() })
      send(event, targets)
    }
    pages?.changed()
    refresh = setTimeout(publish, next)
  }

  function changed(local = false) {
    for (const resolve of waiting) resolve()
    // Do not debounce a local stop into a subsequent approval of identical
    // bytes. Withdraw every live generation before issuing a new proof.
    if (local && published.size && !shutdown.signal.aborted) {
      const { books, extra } = snapshot()
      const listing = new Map([...books, ...extra].map((b) => [b.id, b]))
      for (const [id, prev] of published) {
        if (
          !listing.has(id) ||
          (prev.shared && prev.listing !== JSON.stringify(summary(listing.get(id))))
        ) {
          clearTimeout(timer)
          publish()
          return
        }
      }
    }
    if (!timer && !shutdown.signal.aborted) timer = setTimeout(publish, 100)
  }

  put.onReceive(({ byteLength }) => byteLength <= 512)
  put.onMessage((event, { peerId }) => {
    const peer = direct.get(peerId)
    if (shutdown.signal.aborted || !peer?.providerKey || event?.pubkey !== peer.providerKey) return
    if (!spend(peerId, 'checks')) return
    const record = readProvider(event)
    if (!record || record.peerId !== peerId) return
    if (stops.withdraw(record)) pages?.changed()
    if (!volunteering()) return
    const cache = received.get(peerId) ?? { seq: 0, items: new Map() }
    if (record.seq <= cache.seq) return
    // Reliable ordered delivery and one sequence per signer also cover withdrawals.
    cache.seq = record.seq
    if (stops.permits(event, record) && peer.books.has(record.digest))
      cache.items.set(record.digest, { event, record })
    else cache.items.delete(record.digest)
    received.set(peerId, cache)
  })
  find.onReceive(({ kind, byteLength }) => byteLength <= (kind === 'request' ? 96 : 2048))
  find.onRequest(async (digest, { peerId }) => {
    if (!volunteering() || !direct.has(peerId) || !goodHash(digest)) return null
    if (!spend(peerId, 'requests')) return null
    const events = []
    for (const [id, cache] of received) {
      const item = cache.items.get(digest)
      if (
        id !== peerId &&
        item &&
        stops.permits(item.event, item.record) &&
        direct.get(id)?.books.has(digest)
      )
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
        stops.permits(latest.event, latest) &&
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
          record.event = event
          if (stops.withdraw(record)) pages?.changed()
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
  // A page only prioritizes a known presence. Do not put its rows in the
  // library. The live peer must independently list the exact book.
  async function lookupPages(query, signal) {
    if (!pages || shutdown.signal.aborted || signal.aborted) return false
    const term = goodHash(query) ? query : chooseTerm(query, [])
    if (!term) return false
    const found = await pages.lookup(term, signal)
    const abort = AbortSignal.any([signal, shutdown.signal, AbortSignal.timeout(1800)])
    const visited = new Set()
    for (const hint of found) {
      const { event, peerId, key, digest } = hint
      const record = readProvider(event)
      if (abort.aborted) return false
      if (
        !record ||
        record.key !== key ||
        record.peerId !== peerId ||
        digest !== record.digest ||
        !stops.permits(event, record)
      )
        continue
      // Dial once per peer, but check every returned edition against the full query.
      if (!visited.has(peerId)) {
        visited.add(peerId)
        const attempt = AbortSignal.any([abort, AbortSignal.timeout(600)])
        if (!(await reach(hint, attempt)) || attempt.aborted || !stops.permits(event, record))
          continue
      }
      const p = direct.get(peerId)
      const item = p?.books.get(digest)
      if (
        p?.providerKey === key &&
        p.pageSource &&
        item &&
        (query === digest || matchesBook(item, query))
      )
        return true
    }
    return false
  }
  return {
    lookupPages,
    permissionsChanged() {
      clearTimeout(timer)
      publish()
    },
    capability() {
      const self = community.self()
      if (!self || !volunteering()) return {}
      signer ??= createProviderSigner(self)
      return { providers: 1, providerKey: signer.key }
    },
    changed,
    update(peerId, oldKey) {
      pages?.reconcile(peerId)
      const peer = direct.get(peerId)
      if (!peer || peer.providerKey !== oldKey) received.delete(peerId)
      else {
        const items = received.get(peerId)?.items
        if (items)
          for (const [id, item] of items)
            if (!peer.books.has(id) || !stops.permits(item.event, item.record)) items.delete(id)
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
      unwatch?.()
      pages?.close()
      stops.clear()
      clearTimeout(timer)
      clearTimeout(refresh)
      clearTimeout(retry)
      outstanding.clear()
      signer?.close()
      received.clear()
      published.clear()
    },
  }
}
