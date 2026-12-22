// Synthetic publisher and replaceable, non-retaining Nostr rendezvous only.
// Run under OS loopback isolation. The reader receives no page handles or fixture data.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { mkdtemp, writeFile, unlink, rm, readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { verifyEvent } from 'nostr-tools/pure'
import { chromium } from 'playwright-core'
import { WebSocketServer } from 'ws'

const paired = process.argv.includes('--paired')
const alternate = process.argv.includes('--alternate')
const standalone = process.argv[2] === '--provider'
const native = standalone || process.argv[2] === '--native'
let provider
const expected = process.env.EXPECT_LOOKUP || 'lookup'
const isbn = '9780306406157'
const html = resolve(process.argv[2] || 'OpenRead.html')
const reader = process.argv[3]
  ? resolve(process.argv[3])
  : resolve(import.meta.dirname, 'reader.py')
const hash = (b) => createHash('sha256').update(b).digest('hex')
const data = Buffer.alloc(524325, 'Synthetic garden.\n')
const id = hash(data)
const query = 'vuon doc lap'
const name = 'orchard.txt'
const relay = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false })
await once(relay, 'listening')
const url = 'ws://127.0.0.1:' + relay.address().port
const errors = []
let frames = 0
relay.on('connection', (s, req) => {
  s.path = req.url
  s.subs = new Map()
  s.on('message', (bytes) => {
    const [op, arg, ...rules] = JSON.parse(bytes)
    if (op === 'REQ') {
      s.subs.set(arg, rules)
      if (rules.some((f) => f.kinds.includes(20744))) provider?.announce()
    }
    if (op === 'CLOSE') s.subs.delete(arg)
    if (op !== 'EVENT') return
    frames++
    if (!verifyEvent(arg)) return errors.push('invalid relay event')
    if ([query, name, id, 'Vườn độc lập'].some((s) => bytes.includes(s)))
      errors.push('relay marker')
    s.send(JSON.stringify(['OK', arg.id, true, '']))
    for (const peer of relay.clients)
      if (peer !== s) {
        if (paired && peer.path === '/publisher' && arg.kind === 20744) continue
        for (const [subscription, filters] of peer.subs) {
          if (
            filters.some(
              (r) =>
                r.kinds.includes(arg.kind) &&
                arg.tags.some(([tag, value]) => r['#' + tag]?.includes(value)),
            )
          )
            peer.send(JSON.stringify(['EVENT', subscription, arg]))
        }
      }
  })
})
let browser, child, dir, host
async function nativePublisher() {
  dir = await mkdtemp(resolve(tmpdir(), 'openread-upp-'))
  await writeFile(resolve(dir, name), data)
  await writeFile(
    resolve(dir, 'openread.json'),
    JSON.stringify({ [name]: { title: 'Vườn độc lập', isbn: '0-306-40615-2' } }),
  )
  const bin = resolve(process.env.OPENREAD_HOST || 'apps/host/target/debug/openread-host')
  console.log('Host SHA-256', hash(await readFile(bin)))
  host = spawn(
    bin,
    ['--share', dir, '--listen', '127.0.0.1:0', '--relay', url, '--p2p', '--scan-seconds', '2'],
    { stdio: 'ignore' },
  )
  await once(host, 'spawn')
  return () => unlink(resolve(dir, name))
}
async function launch() {
  console.log('Publisher SHA-256', hash(await readFile(html)))
  browser = await chromium.launch({
    channel: 'chrome',
    args: [
      '--disable-background-networking',
      '--allow-loopback-in-peer-connection',
      '--use-fake-device-for-media-stream',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  })
}
async function webPublisher() {
  await launch()
  const p = await openPage('/publisher')
  await p.click('#add')

  await p.setInputFiles('#file', { name, mimeType: 'text/plain', buffer: data })
  await p.fill('#bookTitle', 'Vườn độc lập')
  await p.locator('#bookIsbn').evaluate((input) => {
    const details = input.closest('details')
    if (details) details.open = true
  })
  await p.fill('#bookIsbn', '0-306-40615-2')
  assert(!(await p.isChecked('#rights')) && !(await p.isChecked('#remember')))
  await p.check('#rights')
  await p.click('#publish')
  const title = p.locator('#rows tr[data-id="' + id + '"] .title')
  await title.waitFor()
  return async () => {
    await title.click()
    assert.equal(await p.textContent('#toggle'), 'Stop seeding')
    await p.click('#toggle')
    await p.waitForSelector('#details', { state: 'hidden' })
  }
}
async function openPage(path) {
  const p = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' })
  await p.context().grantPermissions(['microphone', 'local-network-access'])
  await p.route(/^https?:/, (r) => {
    errors.push('HTTP')
    return r.abort()
  })
  p.on('websocket', (s) => {
    if (s.url() !== url + path) errors.push('unapproved WS')
  })
  p.on('pageerror', (e) => errors.push(e.message))
  // The standalone source accepts only loopback candidates. Limit the
  // lab offer before signing. Leave regular Rust and room cases unchanged.
  if (alternate && path === '/reader')
    await p.addInitScript(() => {
      globalThis.RTCPeerConnection = class extends globalThis.RTCPeerConnection {
        get localDescription() {
          const desc = super.localDescription
          if (!desc) return desc
          return new globalThis.RTCSessionDescription({
            type: desc.type,
            sdp: desc.sdp
              .split('\r\n')
              .filter(
                (line) => !line.startsWith('a=candidate:') || line.split(' ')[4] === '127.0.0.1',
              )
              .join('\r\n'),
          })
        }
      }
    })
  await p.addInitScript(() => {
    globalThis.RTCPeerConnection = class extends globalThis.RTCPeerConnection {
      constructor(options) {
        super({ ...options, iceServers: [] })
      }
      setConfiguration(options) {
        super.setConfiguration({ ...options, iceServers: [] })
      }
    }
  })
  if (path === '/reader')
    await p.addInitScript(() => {
      globalThis.pieces = []
      const send = globalThis.RTCDataChannel.prototype.send
      globalThis.RTCDataChannel.prototype.send = function (data) {
        if (this.label === 'openread-rtc-v1' && typeof data === 'string') {
          const req = JSON.parse(data)
          if (req.op === 'piece') globalThis.pieces.push(['native', req.index])
        } else if (typeof data !== 'string') {
          const b = new Uint8Array(data)
          if (
            b.length > 36 &&
            b[0] === 3 &&
            (b[1] & 15) === 0 &&
            new TextDecoder().decode(b.slice(2, 8)) === 'piece\0'
          ) {
            const off = 36 + b[34] * 256 + b[35]
            const req = JSON.parse(new TextDecoder().decode(b.slice(off)))
            globalThis.pieces.push(['web', req.index])
          }
        }
        return send.call(this, data)
      }
    })
  await p.goto(pathToFileURL(html).href + '#invite')
  await p.fill('#bootstrapUrl', url + path)
  await p.check('#bootstrapConsent')
  await Promise.all([p.waitForEvent('domcontentloaded'), p.click('#bootstrapApply')])
  await p.waitForSelector('html[data-ready=true]')
  return p
}

async function pairTest() {
  const stopWeb = await webPublisher()
  const reader = await openPage('/reader')
  const selector = 'tr[data-id="' + id + '"]'
  const row = reader.locator(selector)
  const sources = (count) =>
    reader.waitForFunction(
      ([s, n]) => globalThis.document.querySelector(s + ' .seed')?.textContent === String(n),
      [selector, count],
    )
  await sources(1)
  if (alternate) {
    provider = await (await import('./provider.mjs')).serveSynthetic(url)
    provider.announce()
  } else await nativePublisher()
  await reader.fill('#query', query)
  await reader.press('#query', 'Enter')
  await sources(2)
  async function fetchVerified() {
    await row.locator('.primary').click()
    assert.equal(await reader.isChecked('#reseed'), false)
    const [file] = await Promise.all([reader.waitForEvent('download'), reader.click('#download')])
    assert.equal(hash(await readFile(await file.path())), id)
    return reader.evaluate(() => globalThis.pieces.splice(0))
  }
  const pieces = await fetchVerified()
  console.log('first transfer', pieces, id)
  assert.deepEqual(pieces.map(([, i]) => i).sort(), [0, 1, 2])
  assert.equal(pieces.filter(([kind]) => kind === 'native').length, 1)
  await stopWeb()
  await sources(1)
  // Withdrawal only removes the publisher. The private download remains.
  await row.locator('.title').click()
  assert.match(await reader.textContent('#toggle'), /I have permission/)
  await reader.click('#remove')
  await reader.waitForSelector('#details', { state: 'hidden' })
  await reader.fill('#query', isbn)
  await reader.press('#query', 'Enter')
  const next = await fetchVerified()
  assert.equal(next.length, 3)
  assert(next.every(([kind]) => kind === 'native'))
  console.log('PASS remaining source after web withdrawal', next, id)
  assert.deepEqual(errors, [])
}

async function readerTest() {
  if (standalone) provider = await (await import('./provider.mjs')).serveSynthetic(url)
  const withdraw = provider?.withdraw ?? (await (native ? nativePublisher() : webPublisher()))
  const args = [
    native ? url : url + '/reader',
    query,
    '--fetch',
    '--watch',
    '--isbn',
    isbn,
    '--expect',
    expected,
  ]
  if (native) args.push('--native')
  const rust = process.env.OPENREAD_RUST_READER
  child = spawn(rust ? resolve(rust) : 'python3', rust ? args : ['-BI', reader, ...args], {
    cwd: rust ? import.meta.dirname : dirname(reader),
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const exit = once(child, 'exit')
  let count = 0
  for await (const line of createInterface({ input: child.stdout })) {
    console.log(line)
    const msg = JSON.parse(line)
    if (!count++) {
      assert.deepEqual(msg, { verified: id, size: data.length, pieces: 3, hits: 1 })
      await withdraw()
    } else assert.deepEqual(msg, { withdrawn: id, refused: ['manifest', 'piece'] })
  }
  assert.deepEqual(await exit, [0, null])
  assert.equal(count, 2)
  assert.deepEqual(errors, [])
  assert(frames > 2)
  console.log(
    'PASS',
    browser?.version() || (standalone ? 'standalone provider' : 'Rust'),
    frames,
    'signed relay events, no HTTP, no relay markers',
  )
}
try {
  if (process.argv.includes('--handoff')) {
    await launch()
    const { handoff } = await import('./handoff.mjs')
    await handoff(openPage, url)
    assert.deepEqual(errors, [])
    console.log('PASS loopback only', frames, 'events')
  } else if (paired) await pairTest()
  else await readerTest()
} finally {
  if (child && child.exitCode === null) child.kill()
  if (host?.pid && host.exitCode === null && host.signalCode === null) {
    host.kill()
    await once(host, 'exit')
  }
  if (dir) await rm(dir, { force: true, recursive: true })
  await provider?.close()
  await browser?.close()
  for (const socket of relay.clients) socket.terminate()
  relay.close()
}
