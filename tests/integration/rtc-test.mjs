// Run the standalone HTML unchanged. Only signaling sockets and ICE configuration
// are isolated. No HTTP requests to the host or public relays are permitted.
import { WebSocketServer } from 'ws'
import { launchChrome } from '../fixtures/private-relay.mjs'
import { verifyEvent } from 'nostr-tools/pure'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash, randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
const dir = await mkdtemp(join(tmpdir(), 'openread-rtc-'))
const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 })
await once(relay, 'listening')
const url = 'ws://127.0.0.1:' + relay.address().port
const events = new Set()
const requests = []
const errors = []
const name = 'synthetic.txt'
const title = 'Jade orchard'
const bytes = Buffer.from(randomBytes(1050000).toString('hex'))
const hash = (b) => createHash('sha256').update(b).digest('hex')
const id = hash(bytes)
const row = 'tr[data-id="' + id + '"]'
const trace = process.env.RTC_TRACE
let browser, child
relay.on('connection', (ws) => {
  ws.subs = new Map()
  ws.on('message', (raw) => {
    const [action, arg, ...filters] = JSON.parse(raw)
    if (action === 'REQ') {
      ws.subs.set(arg, filters)
      ws.send(JSON.stringify(['EOSE', arg]))
    } else if (action === 'CLOSE') ws.subs.delete(arg)
    else if (action === 'EVENT' && [20744, 20745, 20746].includes(arg.kind)) {
      assert(verifyEvent(arg))
      if (events.has(arg.id)) return
      events.add(arg.id)
      if (trace) console.log('event', arg.kind)
      assert(!raw.includes('candidate:') && !raw.includes('orchard') && !raw.includes(name))
      for (const peer of relay.clients)
        for (const [sub, rules] of peer.subs) {
          if (
            rules.some(
              (rule) =>
                rule.kinds?.includes(arg.kind) &&
                arg.tags.some(([k, v]) => rule['#' + k]?.includes(v)),
            )
          )
            peer.send(JSON.stringify(['EVENT', sub, arg]))
        }
    }
  })
})
async function launch(...flags) {
  child = spawn(
    process.env.OPENREAD_HOST || './apps/host/target/debug/openread-host',
    ['--share', dir, '--listen', '127.0.0.1:0', '--scan-seconds', '2', ...flags],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  for await (const line of createInterface({ input: child.stdout }))
    if (line.startsWith('Listening on ')) return
  throw Error('Host failed to start')
}
async function stop() {
  if (child && child.exitCode === null && !child.signalCode) {
    const exit = once(child, 'exit')
    child.kill('SIGTERM')
    await exit
  }
}
try {
  await writeFile(join(dir, name), bytes)
  await writeFile(
    join(dir, 'openread.json'),
    JSON.stringify({ [name]: { title, author: 'Test author' } }),
  )
  for (let i = 0; i < 155; i++)
    await writeFile(join(dir, 'other-' + i + '.txt'), 'Unrelated entry ' + i)
  browser = await launchChrome()
  const page = await browser.newPage()
  // Only the fixture's fake device is visible. Gather loopback candidates in Chrome.
  await page.context().grantPermissions(['microphone'])
  page.setDefaultTimeout(32000)
  page.on('pageerror', (e) => errors.push(e.message))
  if (trace) page.on('console', (msg) => console.log(msg.text().slice(0, 120)))
  await page.route(/^https?:/, (route) => {
    requests.push(route.request().url())
    return route.abort()
  })
  await page.addInitScript((relayUrl) => {
    globalThis.WebSocket = class extends WebSocket {
      constructor() {
        super(relayUrl)
      }
    }
    globalThis.RTCPeerConnection = class extends globalThis.RTCPeerConnection {
      constructor(config) {
        super({ ...config, iceServers: [] })
      }
      createDataChannel(label, ...args) {
        const dc = super.createDataChannel(label, ...args)
        if (label === 'openread-rtc-v1') {
          globalThis.received ??= 0
          dc.addEventListener('message', (e) => {
            globalThis.received += e.data.byteLength
            if (globalThis.received > 320000 && !globalThis.interrupted) {
              globalThis.interrupted = true
              dc.close()
            }
          })
          this.oniceconnectionstatechange = () => console.log('ICE', this.iceConnectionState)
        }
        return dc
      }
    }
  }, url)
  await page.goto(new URL('../../OpenRead.html', import.meta.url).href)
  await page.waitForSelector('html[data-ready=true]')
  assert.equal(await page.inputValue('#hostAddresses'), '')
  await launch('--no-discovery')
  await sleep(900)
  await stop()
  await launch('--relay', url)
  await sleep(1200)
  assert.equal(events.size, 0)
  await stop()
  console.log('PASS no P2P announcement from default or private host')
  await launch('--p2p', '--relay', url)
  await page.locator('#total').filter({ hasText: '156 books' }).waitFor()
  assert.equal(await page.inputValue('#query'), '')
  assert.equal(await page.textContent('#pageNumber'), '1 / 2')
  await page.fill('#query', 'orchard')
  await page.waitForSelector(row)
  assert.match(await page.textContent(row), /Rust WebRTC/)
  assert.match(await page.textContent('#network'), /Rust · WebRTC/)
  await page.fill('#query', '')
  assert.equal(await page.textContent('#total'), '156 books')
  await page.fill('#query', 'test author')
  await page.waitForSelector(row)
  console.log('PASS automatic RTC catalog beyond page one, local filters and author search')
  await stop()
  await page.waitForSelector(row, { state: 'detached' })
  await launch('--p2p', '--relay', url)
  await page.waitForSelector(row)
  console.log('PASS stale source removed and restarted host discovered automatically')
  await page.click(row + ' .primary')
  const [file] = await Promise.all([
    page.waitForEvent('download', { timeout: 75000 }),
    page.click('#download'),
  ])
  assert.equal(file.suggestedFilename(), name)
  assert.equal(hash(await readFile(await file.path())), id)
  assert((await page.evaluate(() => globalThis.received)) > bytes.length)
  assert(await page.evaluate(() => globalThis.interrupted))
  console.log('PASS recovered after closing the channel during transfer')
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
  await page.click('#manageHosts')
  await page.uncheck('#findRtc')
  await page.click('#saveHosts')
  assert.doesNotMatch(await page.textContent('#network'), /Rust/)
  console.log('PASS Chrome RTC download SHA-256', id, 'no HTTP and browser opt-out')
} finally {
  await browser?.close()
  await stop()
  for (const socket of relay.clients) socket.terminate()
  relay.close()
  await rm(dir, { recursive: true, force: true })
}
