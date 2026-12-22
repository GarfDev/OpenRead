// Run from the repository root against the unmodified OpenRead.html. Every browser has a clean profile.
// Use native sockets in the credentialless iframe. Never redirect a public URL.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { verifyEvent } from 'nostr-tools/pure'
import { WebSocketServer } from 'ws'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { launchChrome } from '../fixtures/private-relay.mjs'

const html = pathToFileURL(resolve('OpenRead.html'))
const sha = (data) => createHash('sha256').update(data).digest('hex')
const title = 'The Blue Orchard'
const books = [2021, 2022].map((year) =>
  Buffer.from(('Synthetic orchard ' + year + '\n').repeat(32000)),
)
const id = sha(books[1])
const row = '#rows tr[data-id="' + id + '"]'
const browsers = new Set()
const errors = [],
  audit = []
const key = 'openread.bootstrap'
const fixtures = []
async function relay() {
  const log = { cookies: [], rooms: new Set(), online: true }
  // Keep the port reserved during outages. No client can accidentally reach a
  // different service after the relay disappears.
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, verifyClient: () => log.online })
  await once(server, 'listening')
  const seen = new Set()
  server.on('connection', (socket, req) => {
    log.cookies.push(Boolean(req.headers.cookie))
    socket.subs = new Map()
    socket.on('message', (raw) => {
      const [type, arg, ...filters] = JSON.parse(raw)
      if (type === 'CLOSE') return socket.subs.delete(arg)
      if (type === 'REQ') {
        log.rooms.add(filters.some((f) => f.kinds?.includes(20744)) ? 'rust' : 'community')
        socket.subs.set(arg, filters)
        socket.send(JSON.stringify(['EOSE', arg]))
        return
      }
      if (type !== 'EVENT' || !verifyEvent(arg)) return
      const topic = arg.tags.find(([tag]) => tag === 'x')?.[1]
      if (!topic) return
      socket.send(JSON.stringify(['OK', arg.id, true, '']))
      if (seen.has(arg.id)) return
      seen.add(arg.id)
      for (const peer of server.clients) {
        if (peer === socket) continue
        for (const [sub, rules] of peer.subs)
          if (rules.some((f) => f.kinds?.includes(arg.kind) && f['#x']?.includes(topic)))
            peer.send(JSON.stringify(['EVENT', sub, arg]))
      }
    })
  })
  const fixture = {
    url: 'ws://127.0.0.1:' + server.address().port + '/',
    server,
    log,
    drop() {
      log.online = false
      for (const socket of server.clients) socket.terminate()
    },
  }
  fixtures.push(fixture)
  return fixture
}
async function open(name, site, storageFailure) {
  const browser = await launchChrome()
  browsers.add(browser)
  const p = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' })
  const ctx = p.context()
  // Chromium asks for loopback permission inside an isolated iframe.
  // The launcher supplies fake media devices so Chrome can gather loopback ICE.
  await ctx.grantPermissions(['local-network-access', 'microphone'])
  const counts = { name, ws: [], http: [], ice: [] }
  audit.push(counts)
  p.on('pageerror', (e) => errors.push(e.message))
  await ctx.route(/^https?:/, (route) => {
    const r = route.request()
    if (site && r.isNavigationRequest() && r.url() === site)
      return route.fulfill({ path: resolve('OpenRead.html'), contentType: 'text/html' })
    const url = new URL(r.url())
    counts.http.push(url.origin + url.pathname)
    return route.abort()
  })
  await ctx.exposeFunction('recordTarget', (kind, value) => counts[kind].push(value))
  await ctx.addInitScript(
    ({ allowed, storageFailure }) => {
      if (storageFailure) {
        const get = Storage.prototype.getItem
        Storage.prototype.getItem = function (k) {
          if (k === 'openread.bootstrap' && this === globalThis[storageFailure])
            throw new DOMException('Storage unavailable', 'SecurityError')
          return get.call(this, k)
        }
      }
      globalThis.WebSocket = class extends WebSocket {
        constructor(url, ...args) {
          const target = new URL(url)
          globalThis.recordTarget('ws', target.origin + target.pathname)
          if (!allowed.includes(target.href))
            throw new DOMException('Not a fixture relay', 'SecurityError')
          super(url, ...args)
        }
      }
      function clean(c) {
        for (const s of c?.iceServers || [])
          for (const url of [s.urls].flat()) globalThis.recordTarget('ice', url)
        return { ...c, iceServers: [] }
      }
      globalThis.pcs = []
      globalThis.RTCPeerConnection = class extends globalThis.RTCPeerConnection {
        constructor(c) {
          super(clean(c))
          globalThis.pcs.push(this)
        }
        setConfiguration(c) {
          super.setConfiguration(clean(c))
        }
      }
    },
    { allowed: fixtures.map((r) => r.url), storageFailure },
  )
  if (site)
    await ctx.addCookies([
      { name: 'qa', value: 'synthetic', httpOnly: true, sameSite: 'Strict', url: site },
    ])
  await p.goto((site || html.href) + (storageFailure ? '' : '#invite'))
  await p.waitForSelector('html[data-ready=true]')
  if (!storageFailure) await p.waitForSelector('#bootstrapUrl:focus')
  await sleep(300)
  assert(await p.evaluate(() => navigator.onLine))
  assert.deepEqual([counts.ws, counts.http, counts.ice], [[], [], []])
  return {
    p,
    counts,
    close: async () => {
      await browser.close()
      browsers.delete(browser)
    },
  }
}
async function settings(p) {
  if (!(await p.isVisible('#hosts'))) await p.click('#manageHosts')
  if (!(await p.isVisible('#bootstrapUrl'))) await p.click('#bootstrapSettings summary')
}
async function reload(p, button) {
  if (button) await Promise.all([p.waitForEvent('domcontentloaded'), p.click(button)])
  else await p.reload()
  await p.waitForSelector('html[data-ready=true]')
}
async function resume(p) {
  await reload(p)
  await p.context().setOffline(true)
  await p.waitForFunction(() => !navigator.onLine)
  await p.context().setOffline(false)
  await p.waitForFunction(() => navigator.onLine)
  await p.fill('#query', title)
  await p.press('#query', 'Enter')
  await sleep(1500)
}
async function approve(client, r, remember = false) {
  const { p, counts } = client
  await settings(p)
  const start = counts.ws.length
  await p.fill('#bootstrapUrl', r.url)
  assert(!(await p.isChecked('#bootstrapConsent')) && !(await p.isChecked('#bootstrapRemember')))
  await p.click('#bootstrapApply')
  assert.match(await p.textContent('#bootstrapStatus'), /Check the WSS/)
  assert(!counts.ws.slice(start).includes(r.url))
  await p.check('#bootstrapConsent')
  if (remember) await p.check('#bootstrapRemember')
  await reload(p, '#bootstrapApply')
  assert.equal(await p.evaluate((k) => localStorage.getItem(k), key), remember ? r.url : null)
  assert.equal(await p.evaluate((k) => sessionStorage.getItem(k), key), null)
  await sleep(800)
  const attempts = counts.ws.slice(start)
  for (const endpoint of r.url.split(',')) assert(attempts.includes(endpoint))
  assert.deepEqual(counts.http, [])
}
async function off({ p, counts }) {
  await settings(p)
  const before = counts.ws.length
  await reload(p, '#bootstrapOff')
  await resume(p)
  assert.equal(await p.evaluate((k) => localStorage.getItem(k), key), 'off')
  assert.equal(counts.ws.length, before)
  assert.deepEqual(counts.http, [])
  assert.equal(await p.evaluate(() => globalThis.pcs.length), 0)
}
async function cookies(r) {
  const site = r.url.replace('ws:', 'http:') + 'OpenRead.html'
  const client = await open('web', site)
  const { p, counts } = client
  // A same-origin control proves the cookie would be sent without isolation.
  await p.evaluate(
    (url) =>
      new Promise((resolve, reject) => {
        const s = new WebSocket(url)
        s.onopen = () => {
          s.close()
          resolve()
        }
        s.onerror = () => reject(Error('Control handshake failed'))
      }),
    r.url,
  )
  assert.deepEqual(r.log.cookies, [true])
  await p.evaluate(() => localStorage.setItem('openread.hosts', 'http://127.0.0.1:49313'))
  await approve(client, r, true)
  await reload(p)
  await sleep(1000)
  assert(r.log.cookies.length >= 5 && r.log.cookies.slice(1).every((x) => !x))
  assert.deepEqual(r.log.rooms, new Set(['rust', 'community']))
  assert(counts.ws.every((url) => url === r.url))
  await off(client)
  await client.close()
  console.log(
    'PASS cookie control, isolated community and Rust, no automatic web catalogs, persistent Off',
  )
}
async function publish(p) {
  for (const [i, buffer] of books.entries()) {
    await p.click('#add')
    await p.setInputFiles('#file', {
      name: 'orchard-' + (2021 + i) + '.txt',
      mimeType: 'text/plain',
      buffer,
    })
    if (!(await p.isVisible('#bookYear'))) await p.click('#editionFields summary')
    await p.fill('#bookTitle', title)
    await p.fill('#bookAuthor', 'Mai Nguyen')
    await p.fill('#bookYear', String(2021 + i))
    await p.check('#rights')
    await p.click('#publish')
    await p.waitForSelector('#upload', { state: 'hidden' })
  }
}
async function selected(p) {
  return p.evaluate(async () => {
    for (const pc of globalThis.pcs) {
      if (pc.connectionState !== 'connected') continue
      const stats = await pc.getStats()
      for (const t of stats.values())
        if (t.selectedCandidatePairId) {
          const pair = stats.get(t.selectedCandidatePairId)
          return {
            local: stats.get(pair.localCandidateId).candidateType,
            remote: stats.get(pair.remoteCandidateId).candidateType,
            pairId: pair.id,
            pc: globalThis.pcs.indexOf(pc),
            transport: t.id,
            total: t.bytesReceived,
            received: pair.bytesReceived,
          }
        }
    }
  })
}
try {
  const first = await relay(),
    second = await relay()
  console.log('HTML', sha(await readFile(html)))
  await cookies(first)
  first.drop()
  const reader = await open('clean-reader')
  const { p, counts } = reader
  for (const invalid of [
    'wss://10.0.0.8',
    'wss://[fd00::1]',
    'wss://router',
    'wss://relay.test',
    'wss://printer.local',
    'wss://user@relay.example.org',
  ]) {
    await p.fill('#bootstrapUrl', invalid)
    await p.check('#bootstrapConsent')
    await p.click('#bootstrapApply')
    assert.match(await p.textContent('#bootstrapStatus'), /Check the WSS/)
  }
  assert.deepEqual(counts.ws, [])
  const automatic = process.argv.includes('--approved')
  await approve(reader, automatic ? { url: first.url + ',' + second.url } : first, true)
  await p.fill('#query', title)
  await sleep(1500)
  assert.equal(await selected(p), undefined)
  assert.equal(await p.locator(row).count(), 0)
  assert(counts.ws.every((url) => url === first.url || (automatic && url === second.url)))
  const source = await open('replacement')
  await approve(source, second)
  await publish(source.p)
  if (!automatic) await approve(reader, second, true)
  const switched = counts.ws.indexOf(second.url)
  const start = Date.now()
  await p.fill('#query', title)
  await p.press('#query', 'Enter')
  await p.click('#rows .work .title')
  await p.waitForSelector(row + ' .primary')
  assert.equal(await p.locator('#rows .edition').count(), 2)
  const searchMs = Date.now() - start
  const before = await selected(p)
  await p.click(row + ' .primary')
  assert(!(await p.isChecked('#reseed')))
  const [download] = await Promise.all([p.waitForEvent('download'), p.click('#download')])
  const bytes = await readFile(await download.path())
  assert.equal(sha(bytes), id)
  // ICE can switch candidate pairs during a transfer. Sample the same
  // DTLS transport in that case. Never subtract counters from different pairs.
  const received = (after) => {
    assert.equal(after.pc, before.pc)
    assert.equal(after.transport, before.transport)
    return after.pairId === before.pairId
      ? after.received - before.received
      : after.total - before.total
  }
  let pair = await selected(p)
  for (let n = 0; n < 10 && received(pair) < bytes.length; n++) {
    await sleep(100)
    pair = await selected(p)
  }
  console.log('RTC bytes', before, pair, received(pair))
  assert(received(pair) >= bytes.length)
  assert(
    switched >= 0 &&
      counts.ws
        .slice(switched)
        .every((url) => url === second.url || (automatic && url === first.url)),
  )
  assert(source.counts.ws.every((url) => url === second.url))
  console.log(
    automatic
      ? 'PASS preapproved R2 on staggered join, no manual repair'
      : 'PASS manual R2 after original member and relay left',
    searchMs,
    'ms',
    pair,
    bytes.length,
    id,
  )
  await off(reader)
  await source.close()
  await reader.close()
  for (const store of ['localStorage', 'sessionStorage']) {
    const client = await open(store, first.url.replace('ws:', 'http:') + 'OpenRead.html', store)
    await resume(client.p)
    assert.deepEqual(client.counts.ws, [])
    assert.deepEqual(client.counts.http, [])
    await client.close()
  }
  assert.deepEqual(errors, [])
  assert(audit.every((x) => !x.http.length))
  console.log('PASS storage failures stay offline')
} finally {
  await Promise.all([...browsers].map((browser) => browser.close()))
  for (const fixture of fixtures) {
    fixture.drop()
    fixture.server.close()
  }
  console.log('Endpoint attempts (ICE servers removed before use)', JSON.stringify(audit))
}
