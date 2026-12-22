// Keep both immediate neighbors when views agree. Longer jumps spread traffic
// around the ring. This is a dial preference, never a reason to evict a peer.
export function neighborIds(self, candidates, connected = 0) {
  const ring = [...new Set([self, ...candidates])].sort()
  const index = ring.indexOf(self)
  const selected = new Set()
  for (let step = 1; step <= ring.length / 2; step *= 2) {
    selected.add(ring[(index + step) % ring.length])
    selected.add(ring[(index - step + ring.length) % ring.length])
  }
  return new Set(idleTargets([...selected], connected))
}

// Serial arrivals shift distant ranks. Once there are enough healthy links,
// repair adjacency without chasing every new shortcut.
export function idleTargets(preferred, connected) {
  return connected >= preferred.length ? preferred.slice(0, 2) : preferred
}

// Yield the first hello to a working return path on the same relay.
// Do not count peers that joined through our reply as competing responders.
export function shouldReply(following, repeated, known, independent) {
  if (following && (!repeated || Math.random() * Math.max(4, known) > 3)) return false
  return independent <= 5 || Math.random() * independent <= 5
}

// A connected outbound dial can release its own slot early while searching.
// An offer, timeout or unrelated inbound join never earns that credit.
export const demandStart = 350
// Time for the first catalog after a signed reply. Subsequent healthy joins
// use the normal gap. Never shorten the timeout of an outstanding offer.
export const firstCatalogWait = 300
export function demandGap(pending, joined) {
  return joined && !pending ? 40 : 160 * (1 + Math.sqrt(pending))
}
