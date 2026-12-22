import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bootstrapRelay, relayEndpoint, roomConfig, saveRelay } from '../apps/web/bootstrap.js'
import { rtcHosts } from '../apps/web/rtc-hosts.js'
import { createPeerNetwork } from '../apps/web/peer-network.js'

const value = 'wss://relay.example.org/nostr'
const key = 'openread.bootstrap'
function storage() {
  const map = new Map()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  }
}
const fresh = () => ({ localStorage: storage(), sessionStorage: storage() })
test('one explicit WSS URL or a literal loopback WS', () => {
  for (const input of [
    value,
    'WSS://EXAMPLE.ORG:443',
    'ws://127.0.0.1:8080',
    'ws://[::1]/test',
    'ws://localhost',
  ])
    assert.equal(relayEndpoint(input), new URL(input).href)
  for (const input of [
    null,
    {},
    'ws://example.org',
    'wss://router',
    'wss://foo.local',
    'wss://bar.home.arpa',
    'wss://127.0.0.1',
    'wss://192.168.0.2',
    'wss://100.64.0.2',
    'wss://[fd00::1]',
    'wss://[2001:db8::1]:9090',
    'ws://localhost.evil',
    'ws://127.1',
    'ws://2130706433',
    'ws://0x7f000001',
    'ws://[::ffff:127.0.0.1]',
    'http://localhost',
    'wss://-bad.org',
    'wss://bad..org',
    'wss://a:65536',
    'wss://a:0',
    'wss://[::2',
    'wss://u:p@x',
    'wss://foo\\@evil',
    value + '?secret',
    value + '#secret',
    value + '/../x',
    value + '%20',
    value + '\n',
    value + ' ' + value,
    'wss://' + 'a'.repeat(301),
  ])
    assert.equal(relayEndpoint(input), null, String(input))
})
test('invalid, unapproved or busy changes leave preferences untouched', () => {
  const s = fresh()
  s.localStorage.setItem(key, 'off')
  for (const opts of [
    { value },
    { value, consent: false },
    { value: 'wss://a@evil', consent: true },
  ])
    assert.equal(saveRelay('apply', opts, s), 'invalid')
  for (const action of ['apply', 'clear', 'off'])
    assert.equal(saveRelay(action, { value, consent: true, busy: true }, s), 'busy')
  assert.equal(bootstrapRelay(s), null)
  assert.equal(saveRelay('apply', { value, consent: true }, {}), 'storage')
})
test('switch via a single reload, remember only by consent, forget and opt out durably', () => {
  const s = fresh()
  s.localStorage.setItem('openread.findRtc', 'false')
  assert.equal(bootstrapRelay(s), '')
  assert.equal(saveRelay('apply', { value, consent: true, remember: true }, s), 'reload')
  assert.equal(bootstrapRelay(s), value)
  assert.equal(bootstrapRelay(s), value)
  assert.equal(saveRelay('apply', { value, consent: true }, s), 'reload')
  assert.equal(s.localStorage.getItem(key), null)
  assert.equal(bootstrapRelay(s), value)
  assert.equal(s.sessionStorage.getItem(key), null)
  assert.equal(bootstrapRelay(s), '')
  assert.equal(saveRelay('off', {}, s), 'reload')
  assert.equal(bootstrapRelay(s), null)
  assert.equal(bootstrapRelay(s), null)
  assert.equal(saveRelay('clear', {}, s), 'reload')
  assert.equal(bootstrapRelay(s), '')
  assert.equal(s.localStorage.getItem('openread.findRtc'), 'false')
  s.localStorage.setItem(key, 'https://malformed')
  assert.equal(bootstrapRelay(s), null)
})
test('community and ticket share the exclusive relay and keep ephemeral identity and password', () => {
  for (const config of [{ identity: 'none' }, { identity: 'none', password: 'ticket' }]) {
    assert.deepEqual(roomConfig(config, value), { ...config, relayConfig: { urls: [value] } })
    assert.equal(roomConfig(config, ''), config)
    assert.throws(() => roomConfig(config, null))
  }
})
test('failed sockets never fall back to public relays, off survives recovery and resume', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const sockets = []
  for (const [key, value] of Object.entries({
    navigator: { onLine: true },
    WebSocket: class {
      constructor(url) {
        sockets.push(url)
        throw Error('isolated')
      }
    },
  })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() =>
      before ? Object.defineProperty(globalThis, key, before) : delete globalThis[key],
    )
  }
  for (const endpoint of [value, null]) {
    sockets.length = 0
    const hosts = rtcHosts(
      () => {},
      () => true,
      () => {},
      [],
      () => endpoint,
    )
    hosts.configure(true)
    hosts.pause()
    hosts.resume()
    t.mock.timers.tick(10000)
    hosts.configure(false)
    assert.deepEqual(sockets, endpoint ? [value, value, value] : [])
    const rooms = []
    const rtc = createPeerNetwork({
      online: () => endpoint !== null && navigator.onLine,
      onChange() {},
      joinRoom(config) {
        rooms.push(roomConfig(config, endpoint).relayConfig.urls)
        throw Error('isolated')
      },
    })
    await rtc.connect()
    rtc.recover()
    t.mock.timers.tick(10000)
    rtc.disconnect()
    assert.equal(rooms.length > 0, !!endpoint)
    for (const urls of rooms) assert.deepEqual(urls, [value])
  }
})

test('an unreadable preference cannot silently reconnect to default relays', () => {
  for (const name of ['localStorage', 'sessionStorage']) {
    const s = fresh()
    Object.defineProperty(s, name, {
      get() {
        throw Error('denied')
      },
    })
    assert.equal(bootstrapRelay(s), null)
  }
})

test('one remembered approval covers only its listed rendezvous and tickets, until Off', () => {
  const s = fresh()
  const other = 'wss://second.example.org/'
  const group = value + ', ' + other
  for (const invalid of [
    group + ',',
    group + ',' + value,
    group + ',wss://third.example.org,wss://fourth.example.org',
    group + ',https://other.example.org',
  ])
    assert.equal(saveRelay('apply', { value: invalid, consent: true }, s), 'invalid')
  assert.equal(saveRelay('apply', { value: group, consent: true, remember: true }, s), 'reload')
  const approved = bootstrapRelay(s)
  assert.equal(approved, value + ',' + other)
  assert.equal(relayEndpoint(approved), null)
  for (const config of [{}, { password: 'transfer' }])
    assert.deepEqual(roomConfig(config, approved).relayConfig.urls, [value, other])
  assert.equal(saveRelay('off', {}, s), 'reload')
  assert.equal(bootstrapRelay(s), null)
})
