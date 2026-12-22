// Successive UTC slots share a relay. Clock skew changes the window, never
// the approved set. Start with one extra route on demand or failed handoff.
// A still disconnected reader can try the remaining approved paths in stages.
export function relayWindow(sorted, time, expand, extra = 0) {
  const slot = Math.floor(time / 5000)
  const active = new Set()
  const width = Math.min(sorted.length, expand ? 3 + Math.max(0, Math.min(2, extra)) : 2)
  for (let i = 0; i < width; i++) active.add(sorted[(slot + i) % sorted.length])
  return active
}

// Separate budgets leave room for directed offers when many readers arrive.
// The frame and character checks run before decoding untrusted JSON. The
// signer map lives for one second and cannot grow faster than the frame budget.
export function relayBudget() {
  let second
  let remaining
  const senders = new Map()
  const sockets = new Map()
  return (client, lane, signer, size = 0) => {
    const time = Math.floor(Date.now() / 1000)
    if (time !== second) {
      second = time
      remaining = {
        frames: 1024,
        chars: 4 * 1024 * 1024,
        root: 64,
        signal: 128,
        stop: 128,
        publish: 50,
      }
      senders.clear()
      sockets.clear()
    }
    if (remaining[lane] <= 0 || remaining.chars < size) return false
    if (client) {
      let local = sockets.get(client)
      if (!local) {
        local = { frames: 512, chars: 2 * 1024 * 1024, root: 48, signal: 96, stop: 64 }
        sockets.set(client, local)
      }
      if (local[lane] <= 0 || local.chars < size) return false
      if (signer) {
        let source = senders.get(signer)
        if (!source) {
          source = { root: 16, signal: 48, stop: 50 }
          senders.set(signer, source)
        }
        if (source[lane]-- <= 0) return false
      }
      local[lane]--
      local.chars -= size
    }
    remaining[lane]--
    remaining.chars -= size
    return true
  }
}

// Pick only from currently eligible approved sockets. A tie goes to the
// least recently tried path. A successful setup renews a single preference.
export function retryRoute(routes, time) {
  const recent = (c) => (c.preferredUntil > time ? c.preferredUntil : 0)
  return routes.reduce(
    (best, r) =>
      !best ||
      recent(r) > recent(best) ||
      (recent(r) === recent(best) && r.published < best.published)
        ? r
        : best,
    undefined,
  )
}
