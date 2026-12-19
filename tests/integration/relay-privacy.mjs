/* global dispatchEvent, document, addEventListener, window, top, self, location, HTMLIFrameElement */
// node tests/integration/relay-privacy.mjs [path/to/OpenRead.html]
// Fresh Chrome profiles. The two test names resolve only to the in-memory TLS fixtures.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { WebSocketServer } from 'ws'

const html = await readFile(process.argv[2] || 'OpenRead.html')
console.log('HTML SHA-256', createHash('sha256').update(html).digest('hex'))
const pem = execFileSync(
  'openssl',
  [
    'req',
    '-new',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-subj',
    '/CN=reader.example.org',
    '-addext',
    'subjectAltName=DNS:reader.example.org,DNS:relay.example.org',
    '-days',
    '1',
    '-keyout',
    '-',
    '-out',
    '-',
  ],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
)
const split = pem.indexOf('-----BEGIN CERTIFICATE-----')
const tls = { key: pem.slice(0, split), cert: pem.slice(split) }
const spki = createHash('sha256')
  .update(new X509Certificate(tls.cert).publicKey.export({ format: 'der', type: 'spki' }))
  .digest('base64')
const cookies = ['Strict', 'Lax', 'None', 'None; Partitioned'].map(
  (policy, i) =>
    'canary' + i + '=mock; Secure; HttpOnly; Path=/; Domain=example.org; SameSite=' + policy,
)
let endpoint, browser
const log = [],
  violations = []
const site = createServer(tls, (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/html',
    'Cache-Control': 'no-store',
    'Set-Cookie': cookies,
    'Content-Security-Policy': 'connect-src ' + endpoint,
  })
  res.end(req.url === '/control' ? '<!doctype html><title>Control</title>' : html)
})
const relay = createServer(tls, (_, res) => {
  res.writeHead(404)
  res.end()
})
const wss = new WebSocketServer({ server: relay, maxPayload: 65536 })
wss.on('connection', (socket, req) => {
  const row = {
    origin: req.headers.origin,
    cookies: (req.headers.cookie || '')
      .split('; ')
      .filter(Boolean)
      .map((c) => c.split('=')[0]),
    kinds: new Set(),
  }
  log.push(row)
  if ('wss://' + req.headers.host + req.url !== endpoint) violations.push('Wrong relay path')
  socket.on('message', (data) => {
    const [op, id, ...filters] = JSON.parse(data.toString())
    if (op !== 'REQ') return
    if (id === 'openread-rtc-v1' && filters.some((f) => f.kinds?.includes(20744)))
      row.kinds.add('host')
    if (filters.some((f) => f['#x'])) row.kinds.add('community')
    socket.send(JSON.stringify(['EOSE', id]))
  })
  socket.on('error', () => violations.push('Relay socket error'))
})
const until = async (fn, why) => {
  for (let i = 0; i < 120; i++) {
    if (fn()) return
    await wait(50)
  }
  assert.fail(why)
}
const ready = async (p) => p.waitForSelector('html[data-ready=true]')
async function resume(p) {
  await p.evaluate(() => {
    for (const event of ['offline', 'online', 'pageshow']) dispatchEvent(new Event(event))
    for (const event of ['resume', 'visibilitychange']) document.dispatchEvent(new Event(event))
    const query = document.querySelector('#query')
    query.value = 'synthetic'
    query.dispatchEvent(new Event('input'))
  })
  await wait(650)
}
async function test(host) {
  const origin = 'https://reader.example.org:' + site.address().port
  endpoint = 'wss://' + host + ':' + relay.address().port + '/community'
  const ctx = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' })
  await ctx.route('**/*', (route) => {
    const url = route.request().url()
    if (url === origin + '/' || url === origin + '/control') return route.continue()
    violations.push('Unexpected HTTP ' + new URL(url).origin)
    return route.abort()
  })
  await ctx.exposeBinding('reportAttempt', (_, kind) => violations.push(kind))
  await ctx.addInitScript(() => {
    addEventListener('securitypolicyviolation', (e) => window.reportAttempt(e.effectiveDirective))
    window.RTCPeerConnection = class {
      constructor() {
        window.reportAttempt('unexpected RTC')
        throw Error('No ICE in fixture')
      }
    }
    if (top === self && location.protocol === 'https:')
      localStorage.setItem('openread.hosts', 'https://books.example.org')
  })
  ctx.on('page', (page) => {
    page.on('pageerror', (e) => violations.push(e.message))
    page.on('websocket', (ws) => {
      if (ws.url() !== endpoint) violations.push('Other WebSocket')
    })
  })
  ctx.setDefaultTimeout(8500)
  const p = await ctx.newPage()
  await p.goto(origin + '/control')
  await p.evaluate(
    (url) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(url)
        ws.onopen = () => ws.close()
        ws.onclose = () => resolve()
        ws.onerror = () => reject(Error('Control handshake failed'))
      }),
    endpoint,
  )
  assert.equal(log.length, 1)
  assert.equal(
    log[0].cookies.length,
    4,
    'Control must send Strict, Lax, None and Partitioned cookies',
  )
  assert.equal(log[0].origin, origin)
  console.log(host, 'control sent all four cookies')
  log.length = 0
  await p.goto(origin + '/#invite')
  await ready(p)
  await p.fill('#bootstrapUrl', endpoint)
  assert.equal(await p.isChecked('#bootstrapConsent'), false)
  await p.click('#bootstrapApply')
  await resume(p)
  assert.equal(log.length, 0, 'Invitation connected before consent')
  assert.deepEqual(violations, [])
  await p.check('#bootstrapConsent')
  await p.check('#bootstrapRemember')
  const reloadBy = async (id) => {
    await Promise.all([p.waitForEvent('framenavigated', (f) => f === p.mainFrame()), p.click(id)])
    await ready(p)
  }
  const verify = async (from, stage) => {
    const kinds = () => new Set(log.slice(from).flatMap((r) => [...r.kinds]))
    await until(
      () => kinds().has('host') && kinds().has('community'),
      stage + ' missing subscriptions',
    )
    for (const row of log.slice(from)) {
      assert.deepEqual(row.cookies, [], stage + ' sent existing cookies')
      assert.equal(row.origin, origin, stage + ' unexpected Origin')
    }
    assert.deepEqual(violations, [])
    console.log(host, stage, 'host + community, cookies=0, Origin=' + origin)
  }
  await reloadBy('#bootstrapApply')
  await verify(0, 'consent')
  const first = log.length
  await p.reload()
  await ready(p)
  await verify(first, 'remembered')
  const second = log.length
  for (const socket of wss.clients) socket.terminate()
  await resume(p)
  await verify(second, 'reconnect')
  const silent = log.length
  for (const mode of ['unsupported', 'storage']) {
    const q = await ctx.newPage()
    await q.addInitScript((mode) => {
      if (mode === 'unsupported') delete HTMLIFrameElement.prototype.credentialless
      else {
        const original = Storage.prototype.getItem
        Storage.prototype.getItem = function (key) {
          if (key === 'openread.bootstrap') throw new DOMException('Denied', 'SecurityError')
          return original.call(this, key)
        }
      }
    }, mode)
    await q.goto(origin)
    await ready(q)
    await resume(q)
    assert.equal(log.length, silent, mode + ' did not fail closed')
    await q.close()
  }
  await p.click('#manageHosts')
  await p.evaluate(() => {
    document.querySelector('#bootstrapSettings').open = true
  })
  await reloadBy('#bootstrapOff')
  await p.reload()
  await ready(p)
  await resume(p)
  await p.click('#manageHosts')
  await p.click('#saveHosts')
  await resume(p)
  assert.equal(await p.evaluate(() => localStorage.getItem('openread.bootstrap')), 'off')
  assert.equal(log.length, silent, 'Discovery resumed after Off')
  assert.deepEqual(violations, [])
  console.log(
    host,
    'PASS #invite, no fallback, unsupported/storage, Off reload + save + resume, zero catalog requests',
  )
  await ctx.close()
  log.length = 0
}
try {
  for (const server of [site, relay]) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
  }
  browser = await chromium.launch({
    channel: 'chrome',
    args: [
      '--disable-background-networking',
      '--disable-sync',
      '--disable-component-update',
      '--no-proxy-server',
      '--host-resolver-rules=MAP reader.example.org 127.0.0.1, MAP relay.example.org 127.0.0.1, MAP * ~NOTFOUND',
      '--ignore-certificate-errors-spki-list=' + spki,
    ],
  })
  console.log('Chrome', browser.version())
  for (const host of ['reader.example.org', 'relay.example.org']) await test(host)
} finally {
  await browser?.close()
  for (const socket of wss.clients) socket.terminate()
  wss.close()
  relay.close()
  site.close()
}
