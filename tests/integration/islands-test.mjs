/* global document, window, RTCPeerConnection, RTCDataChannel */
// Synthetic operator loss and route change. Run only under loopback OS isolation.
import assert from 'node:assert/strict'
import { verifyEvent } from 'nostr-tools/pure'
import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { launchChrome } from '../fixtures/private-relay.mjs'

const html = new URL('../../OpenRead.html', import.meta.url)
const sha = (data) => createHash('sha256').update(data).digest('hex')
const bytes = Buffer.from('Synthetic citrus and apricot.\n'.repeat(22000))
const id = sha(bytes),
  title = 'Golden Apricot'
const solo = Buffer.from('One temporary listing.')
const row = (key) => 'tr[data-id="' + key + '"]'
const clients = new Set(),
  relays = new Set(),
  errors = []
const ms = (start) => Math.round(performance.now() - start)
const record = (o) => console.log(JSON.stringify(o))
async function island(name) {
  const child = fork(new URL('../fixtures/island.mjs', import.meta.url))
  relays.add(child)
  const [url] = await once(child, 'message')
  assert.match(url, /^ws:\/\/127\.0\.0\.1:\d+$/)
  record({ name, pid: child.pid, url })
  return {
    url,
    async online(value) {
      const reply = once(child, 'message')
      child.send(value)
      const [stats] = await reply
      record({ name, online: value, ...stats })
      return stats
    },
    async exit() {
      const ended = once(child, 'exit')
      child.disconnect()
      const [code] = await ended
      relays.delete(child)
      assert.equal(code, 0)
      record({ exited: name, code })
    },
  }
}
async function join(name, ...routes) {
  const browser = await launchChrome()
  clients.add(browser)
  const p = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' })
  p.setDefaultTimeout(20000)
  const urls = routes.map((r) => r.url + '/' + name)
  await p.context().grantPermissions(['microphone', 'local-network-access'])
  await p.route(/^https?:/, (route) => {
    errors.push('unexpected HTTP')
    return route.abort()
  })
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('websocket', (s) => {
    if (!urls.includes(s.url())) errors.push('unknown relay')
  })
  await p.addInitScript((allowed) => {
    globalThis.WebSocket = class extends WebSocket {
      constructor(url, ...args) {
        if (!allowed.includes(String(url))) throw Error('outside fixture')
        super(url, ...args)
      }
    }
    globalThis.links = []
    globalThis.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(c) {
        super({ ...c, iceServers: [] })
        globalThis.links.push(this)
      }
      setConfiguration(c) {
        super.setConfiguration({ ...c, iceServers: [] })
      }
    }
    globalThis.lifecycle = []
    for (const type of ['freeze', 'resume'])
      document.addEventListener(type, () => globalThis.lifecycle.push(type))
    for (const type of ['offline', 'online'])
      window.addEventListener(type, () => globalThis.lifecycle.push(type))
    navigator.connection?.addEventListener('change', () => globalThis.lifecycle.push('change'))
    globalThis.leases = {}
    const send = RTCDataChannel.prototype.send
    RTCDataChannel.prototype.send = function (data) {
      if (ArrayBuffer.isView(data)) {
        const b = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        if (
          b.length > 36 &&
          b[0] === 3 &&
          b[1] === 16 &&
          new TextDecoder().decode(b.slice(2, 13)) === 'providerPut'
        ) {
          const event = JSON.parse(new TextDecoder().decode(b.slice(36 + b[34] * 256 + b[35])))
          if (event.kind === 20747) {
            const [, , digest, available] = JSON.parse(event.content)
            if (available) globalThis.leases[digest] = event
          }
        }
      }
      return send.call(this, data)
    }
  }, urls)
  await p.goto(html.href + '#invite')
  await p.waitForSelector('#bootstrapUrl:focus')
  assert.equal(await p.evaluate(() => localStorage.getItem('openread.bootstrap')), null)
  assert.equal(await p.evaluate(() => globalThis.links.length), 0)
  await p.fill('#bootstrapUrl', urls.join(','))
  await p.check('#bootstrapConsent')
  await Promise.all([p.waitForEvent('domcontentloaded'), p.click('#bootstrapApply')])
  await p.waitForSelector('html[data-ready=true]')
  assert.equal(await p.evaluate(() => localStorage.getItem('openread.bootstrap')), null)
  return p
}
async function publish(p, name, buffer) {
  await p.click('#add')
  await p.setInputFiles('#file', { name: name + '.txt', mimeType: 'text/plain', buffer })
  assert(!(await p.isChecked('#rights')) && !(await p.isChecked('#remember')))
  await p.check('#rights')
  await p.click('#publish')
  await p.waitForSelector('#upload', { state: 'hidden' })
}
async function sources(p, key, n) {
  await p.waitForFunction(
    ([sel, count]) => Number(document.querySelector(sel + ' .seed')?.textContent ?? 0) === count,
    [row(key), n],
  )
}
async function query(p) {
  await p.fill('#query', title)
  await p.press('#query', 'Enter')
}
async function verify(p) {
  await p.click(row(id) + ' .primary:enabled')
  assert(!(await p.isChecked('#reseed')))
  const [file] = await Promise.all([p.waitForEvent('download'), p.click('#download')])
  assert.equal(sha(await readFile(await file.path())), id)
}
async function main() {
  record({ html: sha(await readFile(html)), id, bytes: bytes.length })
  const a = await island('A'),
    b = await island('B'),
    c = await island('C'),
    d = await island('D')
  assert.equal(new Set([...relays].map((r) => r.pid)).size, 4)
  await c.online(false)
  const owner = await join('owner', a)
  await publish(owner, title, bytes)
  const backup = await join('backup', a, b, c)
  await backup.click(row(id) + ' .title')
  assert(!(await backup.isChecked('#replicaRights')))
  await backup.check('#replicaRights')
  await backup.click('#replicaApprove')
  await backup.click('#manageHosts')
  await backup.waitForSelector('#replicaList [data-state=ready]')
  await backup.click('#hosts [data-close]')
  await owner.context().browser().close()
  clients.delete(owner.context().browser())
  await a.exit()
  const cold = performance.now()
  const reader = await join('fresh', b, c)
  const search = performance.now()
  await query(reader)
  await reader.waitForSelector(row(id) + ' .primary:enabled')
  const searchMs = ms(search)
  await sources(reader, id, 1)
  await verify(reader)
  record({ afterExit: true, searchMs, coldVerifiedMs: ms(cold) })
  const other = await join('other', b, c)
  await publish(other, title, bytes)
  await publish(other, 'Fleeting', solo)
  await reader.fill('#query', '')
  await sources(reader, id, 2)
  await sources(reader, sha(solo), 1)
  await other.waitForFunction((key) => !!globalThis.leases[key], sha(solo))
  const listing = await other.evaluate((key) => globalThis.leases[key], sha(solo))
  assert(verifyEvent(listing))
  const lease = listing.created_at * 1000 + 60000
  assert(lease > Date.now())
  await sources(backup, sha(solo), 1)
  await sources(backup, id, 2)
  const partition = performance.now()
  await reader.context().setOffline(true)
  await reader.waitForFunction(
    () => !navigator.onLine && globalThis.links.every((p) => p.connectionState !== 'connected'),
  )
  await sources(reader, id, 0)
  // Headless Chrome may acknowledge lifecycle commands while staying
  // visible. Exercise the DOM handlers explicitly and keep wall time real.
  await reader.evaluate(() => document.dispatchEvent(new Event('freeze')))
  const withdrawn = performance.now()
  for (const key of [sha(solo), id]) {
    await other.click(row(key) + ' .title')
    await other.click('#toggle')
    await other.waitForSelector('#details', { state: 'hidden' })
  }
  await sources(backup, sha(solo), 0)
  await sources(backup, id, 1)
  record({ connectedWithdrawalMs: ms(withdrawn), lease })
  assert((await b.online(false)).events > 0)
  assert.equal((await c.online(true)).events, 0)
  const alone = await join('alone', d)
  const isolation = performance.now()
  await query(alone)
  await sleep(10000)
  assert.equal(await alone.locator(row(id) + ' .primary:enabled').count(), 0)
  assert.equal(
    await alone.evaluate(() => globalThis.links.some((p) => p.connectionState === 'connected')),
    false,
  )
  record({ noPathMs: ms(isolation), verified: false })
  await sleep(Math.max(0, 66000 - ms(partition)))
  assert(Date.now() > lease)
  const heal = performance.now()
  await reader.evaluate(() => document.dispatchEvent(new Event('resume')))
  await reader.context().setOffline(false)
  await reader.waitForFunction(() => navigator.onLine)
  await reader.evaluate(() => navigator.connection?.dispatchEvent(new Event('change')))
  const lifecycle = await reader.evaluate(() => globalThis.lifecycle)
  record({ lifecycle, synthetic: ['freeze', 'resume', 'change'], expiredByMs: Date.now() - lease })
  for (const event of ['freeze', 'resume', 'offline', 'online', 'change'])
    assert(lifecycle.includes(event))
  await query(reader)
  await sources(reader, id, 1)
  const visible = ms(heal)
  await reader.fill('#query', '')
  await sources(reader, sha(solo), 0)
  await reader.click(row(id) + ' .title')
  assert.match(await reader.textContent('#toggle'), /I have permission/)
  await reader.click('#remove')
  await reader.waitForSelector('#details', { state: 'hidden' })
  await query(reader)
  await verify(reader)
  const verifiedMs = ms(heal)
  await reader.fill('#query', '')
  await sleep(1200)
  await sources(reader, id, 1)
  await sources(reader, sha(solo), 0)
  record({
    partitionMs: Math.round(heal - partition),
    visible,
    verifiedMs,
    surviving: 1,
    expired: true,
  })
  const state = await c.online(true)
  assert(state.events > 0 && state.sockets >= 2)
  assert.deepEqual(errors, [])
  for (const endpoint of [b, c, d]) await endpoint.exit()
}
try {
  await main()
} finally {
  for (const browser of clients) await browser.close()
  for (const relay of relays) if (relay.connected) relay.disconnect()
}
