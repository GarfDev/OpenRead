// Loopback rendezvous for RTC v1. No stored presences or external sockets.
import { once } from 'node:events'
import { verifyEvent } from 'nostr-tools/pure'
import { WebSocketServer } from 'ws'

export async function nativeRelay(errors) {
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(relay, 'listening')
  const url = 'ws://127.0.0.1:' + relay.address().port
  const events = new Set()
  relay.on('connection', (socket) => {
    socket.subs = new Map()
    socket.on('message', (raw) => {
      const [op, event, ...filters] = JSON.parse(raw)
      if (op === 'REQ') {
        socket.subs.set(event, filters)
        socket.send(JSON.stringify(['EOSE', event]))
        return
      }
      if (op === 'CLOSE') return socket.subs.delete(event)
      if (op !== 'EVENT' || ![20744, 20745, 20746].includes(event.kind) || events.has(event.id))
        return
      if (!verifyEvent(event)) return errors.push('Invalid signature')
      events.add(event.id)
      for (const peer of relay.clients) {
        if (peer === socket) continue
        for (const [sub, rules] of peer.subs) {
          if (
            rules.some(
              (rule) =>
                rule.kinds?.includes(event.kind) &&
                event.tags.some(([k, v]) => rule['#' + k]?.includes(v)),
            )
          )
            peer.send(JSON.stringify(['EVENT', sub, event]))
        }
      }
    })
  })

  return {
    url,
    close() {
      for (const socket of relay.clients) socket.terminate()
      relay.close()
    },
  }
}
