// Minimal in-memory Nostr relay for Trystero browser tests. The first room
// each browser joins is the community. Invitations use separate room keys.
import { once } from 'node:events'
import { verifyEvent } from 'nostr-tools/pure'
import { chromium } from 'playwright-core'
import { WebSocketServer } from 'ws'

export const replayArgs = [
  '--disable-background-networking',
  '--disable-features=WebRtcHideLocalIpsWithMdns',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  '--allow-loopback-in-peer-connection',
  '--use-fake-device-for-media-stream',
]
export function launchChrome() {
  return chromium.launch({ channel: 'chrome', args: replayArgs })
}

// Shared by Playwright and Puppeteer. Install before navigating to the app.
export function isolateNetwork({ relayUrl, turnUrl }) {
  globalThis.WebSocket = class extends WebSocket {
    constructor() {
      super(relayUrl)
    }
  }
  // Retain only credentials supplied by the app for this exact fixture URI.
  function isolate(config) {
    if (!turnUrl) return { ...config, iceServers: [] }
    const iceServers = (config?.iceServers ?? [])
      .filter(({ urls }) => [urls].flat().includes(turnUrl))
      .map((server) => ({ ...server, urls: turnUrl }))
    return { ...config, iceServers, iceTransportPolicy: 'relay' }
  }
  globalThis.RTCPeerConnection = class extends globalThis.RTCPeerConnection {
    constructor(config) {
      super(isolate(config))
    }
    setConfiguration(config) {
      super.setConfiguration(isolate(config))
    }
  }
}

export async function isolatedPage(browser, url, errors, turnUrl, options = {}) {
  if (turnUrl !== undefined && !/^turn:127\.0\.0\.1:[1-9]\d{0,4}\?transport=udp$/.test(turnUrl))
    throw Error('Expected the loopback TURN fixture')
  const page = await browser.newPage({ ...options, locale: 'en-US', serviceWorkers: 'block' })
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route(/^https?:/, (route) => {
    errors.push('Unexpected HTTP request')
    return route.abort()
  })
  await page.addInitScript(isolateNetwork, { relayUrl: url, turnUrl })
  return page
}

export async function privateRelay(allowCommunity = () => true) {
  let online = true
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0, verifyClient: () => online })
  await once(relay, 'listening')
  const url = 'ws://127.0.0.1:' + relay.address().port
  const browsers = []
  const errors = []
  const seen = new Set()
  const community = new Map()
  const introductions = new Set()
  relay.on('connection', (socket, request) => {
    socket.name = request.url.slice(1)
    socket.subs = new Map()
    socket.on('message', (raw) => {
      const [action, arg, ...filters] = JSON.parse(raw)
      if (action === 'CLOSE') return socket.subs.delete(arg)
      if (action === 'REQ') {
        socket.subs.set(arg, filters)
        socket.send(JSON.stringify(['EOSE', arg]))
        return
      }
      if (action !== 'EVENT') return
      const topic = arg.tags.find(([tag]) => tag === 'x')?.[1]
      if (!topic) return
      if (!verifyEvent(arg)) return errors.push('Invalid Nostr signature')
      socket.send(JSON.stringify(['OK', arg.id, true, '']))
      if (seen.has(arg.id)) return
      seen.add(arg.id)
      if (!community.has(socket.name)) community.set(socket.name, arg.pubkey)
      const invited = community.get(socket.name) !== arg.pubkey
      for (const peer of relay.clients) {
        if (peer.name === socket.name || (!invited && !allowCommunity(socket.name, peer.name)))
          continue
        for (const [sub, rules] of peer.subs) {
          if (!rules.some((r) => r.kinds?.includes(arg.kind) && r['#x']?.includes(topic))) continue
          if (invited) introductions.add(socket.name + '>' + peer.name)
          peer.send(JSON.stringify(['EVENT', sub, arg]))
        }
      }
    })
  })
  return {
    url,
    errors,
    introductions,
    setOnline(value) {
      online = value
      if (!online) for (const socket of relay.clients) socket.terminate()
      return { events: seen.size, sockets: relay.clients.size }
    },
    async open(name, turnUrl) {
      const browser = await launchChrome()
      browsers.push(browser)
      const page = await isolatedPage(browser, url + '/' + name, errors, turnUrl)
      await page.context().grantPermissions(['microphone'])
      return page
    },
    async page(engine, name, options, launchOptions) {
      const browser = await engine.launch(
        engine === chromium ? { channel: 'chrome', args: replayArgs } : launchOptions,
      )
      browsers.push(browser)
      const page = await isolatedPage(browser, url + '/' + name, errors, undefined, options)
      // Grant only the fake microphone so Chrome gathers loopback ICE candidates.
      if (engine === chromium) await page.context().grantPermissions(['microphone'])
      return page
    },
    async close() {
      await Promise.all(browsers.map((browser) => browser.close()))
      for (const socket of relay.clients) socket.terminate()
      relay.close()
    },
  }
}
