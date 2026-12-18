// Run after building the standalone HTML and Rust host. ROTATION_EXCHANGE=1
// withholds host five's presence from Chrome, so only RTC peer exchange can find it.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { finalizeEvent, generateSecretKey, verifyEvent } from 'nostr-tools/pure'
import { isolatedPage, launchChrome } from './private-relay.mjs'
import { WebSocketServer } from 'ws'

const exchange = process.env.ROTATION_EXCHANGE === '1'
const topic = 'openread-rtc-v1'
const name = 'quartz-orchard.txt'
const bytes = Buffer.from('A synthetic rotation fixture.\n'.repeat(90000))
const hash = (data) => createHash('sha256').update(data).digest('hex')
const row = (data) => 'tr[data-id="' + hash(data) + '"]'
const misses = Array.from({ length: 4 }, (_, i) => Buffer.from('Synthetic miss ' + i))
const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 })
await once(relay, 'listening')
const url = 'ws://127.0.0.1:' + relay.address().port
const root = await mkdtemp(join(tmpdir(), 'openread-rotation-'))
const children = []
const errors = []
const presence = new Map()
const readers = new Set()
const roomKeys = new Set()
const offers = new Set()
const seen = new Set()
const privateData = /candidate:|\b(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.|\[::1\]/i
let browser, page
let showFifth = false

function invalidHints() {
  const now = Math.floor(Date.now() / 1000)
  const sign = (fields) =>
    finalizeEvent(
      { kind: 20744, tags: [['t', topic]], content: '', created_at: now, ...fields },
      generateSecretKey(),
    )
  return [
    sign({ created_at: now - 90 }),
    sign({ created_at: now + 90 }),
    sign({ content: 'http://192.168.1.8:7331/' }),
    { ...sign(), sig: '0'.repeat(128) },
  ]
}

function send(socket, event) {
  for (const [sub, rules] of socket.subs)
    if (
      rules.some(
        (rule) =>
          rule.kinds?.includes(event.kind) &&
          event.tags.some(([k, v]) => rule['#' + k]?.includes(v)),
      )
    )
      socket.send(JSON.stringify(['EVENT', sub, event]))
}

relay.on('connection', (socket, request) => {
  socket.index = Number(request.url.slice(1))
  socket.subs = new Map()
  socket.on('message', (raw) => {
    try {
      const [action, event, ...rules] = JSON.parse(raw)
      if (action === 'CLOSE') return socket.subs.delete(event)
      if (action === 'REQ') {
        socket.subs.set(event, rules)
        if (event === topic) {
          for (const hint of invalidHints()) send(socket, hint)
        }
        if (!socket.index && event === topic) {
          readers.add(rules.find((rule) => rule.kinds.includes(20746))['#p'][0])
          for (let i = 1; i <= 4; i++) send(socket, presence.get(i))
        }
        socket.send(JSON.stringify(['EOSE', event]))
        return
      }
      if (action !== 'EVENT') return
      if (event.tags[0]?.[0] === 'x') return roomKeys.add(event.pubkey)
      if (![20744, 20745, 20746].includes(event.kind)) return
      assert(verifyEvent(event))
      if (seen.has(event.id)) return
      seen.add(event.id)
      assert.doesNotMatch(raw.toString(), privateData)
      assert.doesNotMatch(raw.toString(), /quartz|orchard|absentbook/i)
      if (event.kind === 20744) {
        assert.equal(event.content, '')
        assert.deepEqual(event.tags, [['t', topic]])
        presence.set(socket.index, event)
      } else {
        const key = event.tags[0][1]
        assert.deepEqual(event.tags, [['p', key]])
        if (event.kind === 20746) assert(readers.has(key))
      }
      if (event.kind === 20745) {
        assert(readers.has(event.pubkey))
        const key = event.tags[0][1]
        assert(
          [...presence.values()].some((p) => p.pubkey === key),
          'Dialed an invalid hint',
        )
        offers.add(key)
      }
      for (const peer of relay.clients) {
        if (event.kind === 20744 && socket.index === 5 && !(peer.index ? exchange : showFifth))
          continue
        send(peer, event)
      }
    } catch (error) {
      errors.push(error.message)
    }
  })
})

async function until(check, reason) {
  for (let i = 0; i < 200; i++) {
    assert.deepEqual(errors, [])
    if (check()) return
    await sleep(50)
  }
  assert.fail(reason)
}

async function start(index, data) {
  const dir = join(root, String(index))
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, index === 5 ? name : 'miss-' + index + '.txt'), data)
  const child = spawn(
    process.env.OPENREAD_HOST || './host/target/debug/openread-host',
    ['--share', dir, '--listen', '127.0.0.1:0', '--p2p', '--relay', url + '/' + index],
    { stdio: 'ignore' },
  )
  children.push(child)
  child.on('error', (error) => errors.push(error.message))
  await until(() => presence.has(index), 'Missing Rust presence for host ' + index)
  return child
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode || !child.pid) return
  const done = once(child, 'exit')
  child.kill()
  await done
}

async function configure(enabled) {
  await page.click('#manageHosts')
  assert.equal(await page.inputValue('#hostAddresses'), '')
  await page.setChecked('#findRtc', enabled)
  await page.click('#saveHosts')
}

try {
  await Promise.all(misses.map((data, i) => start(i + 1, data)))
  const fifth = await start(5, bytes)
  const target = presence.get(5)
  assert.equal(new Set([...presence.values()].map((e) => e.pubkey)).size, 5)
  browser = await launchChrome()
  page = await isolatedPage(browser, url + '/0', errors)
  page.setDefaultTimeout(20000)
  await page.addInitScript(() => {
    const active = new Set()
    globalThis.stats = { peak: 0, pieces: 0, exchanges: 0, closed: 0 }
    globalThis.RTCPeerConnection = class extends globalThis.RTCPeerConnection {
      createDataChannel(label, ...args) {
        const dc = super.createDataChannel(label, ...args)
        if (label !== 'openread-rtc-v1') return dc
        active.add(this)
        globalThis.stats.peak = Math.max(globalThis.stats.peak, active.size)
        // Give another query time to trigger rotation while a real piece is outstanding.
        const send = dc.send.bind(dc)
        dc.send = (message) => {
          const { op } = JSON.parse(message)
          if (op === 'presence') globalThis.stats.exchanges++
          if (op !== 'piece' || ++globalThis.stats.pieces > 1) return send(message)
          setTimeout(() => {
            if (dc.readyState === 'open') send(message)
          }, 6000)
        }
        return dc
      }
      close() {
        if (active.delete(this)) globalThis.stats.closed++
        super.close()
      }
    }
  })
  await page.goto(new URL('OpenRead.html', import.meta.url).href)
  await page.waitForSelector('html[data-ready=true]')
  await Promise.all(misses.map((data) => page.waitForSelector(row(data))))
  assert.equal(await page.locator(row(bytes)).count(), 0)
  assert.equal(offers.size, 4)
  assert(!offers.has(target.pubkey))
  assert.deepEqual(errors, [])
  console.log('PASS four live misses, invalid presence ignored')
  if (!exchange) {
    showFifth = true
    for (const socket of relay.clients) if (!socket.index) send(socket, target)
  }
  await page.fill('#query', 'quartz')
  await page.waitForSelector(row(bytes))
  assert(offers.has(target.pubkey))
  assert.match(await page.textContent(row(bytes)), /Rust WebRTC/)
  if (exchange) assert(await page.evaluate(() => globalThis.stats.exchanges > 0))
  console.log('PASS fifth host via', exchange ? 'peer exchange' : 'relay rotation')
  await page.click(row(bytes) + ' .primary')
  const before = await page.evaluate(() => globalThis.stats.closed)
  const [file] = await Promise.all([
    page.waitForEvent('download', { timeout: 45000 }),
    (async () => {
      await page.click('#download')
      await page.waitForFunction(() => globalThis.stats.pieces > 0)
      await start(6, 'Another unrelated book')
      await page.fill('#query', 'absentbook')
    })(),
  ])
  assert.equal(file.suggestedFilename(), name)
  assert.equal(hash(await readFile(await file.path())), hash(bytes))
  const stats = await page.evaluate(() => globalThis.stats)
  assert.equal(stats.peak, 4)
  assert.equal(stats.closed, before, 'Rotation interrupted an active transfer')
  assert.deepEqual(errors, [])
  console.log('PASS active transfer protected, SHA-256 verified, peak RTC', stats.peak)
  await configure(false)
  assert.equal(readers.size, 1)
  await stop(fifth)
  presence.delete(5)
  await start(5, bytes)
  assert.notEqual(presence.get(5).pubkey, target.pubkey)
  await configure(true)
  await until(() => readers.size === 2, 'Browser reused the session key')
  await configure(false)
  const storage = await page.evaluate(async () => {
    const values = [globalThis.localStorage, globalThis.sessionStorage]
    for (const { name } of await globalThis.indexedDB.databases()) {
      const db = await new Promise((resolve, reject) => {
        const request = globalThis.indexedDB.open(name)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      for (const store of db.objectStoreNames)
        values.push(
          await new Promise((resolve, reject) => {
            const request = db.transaction(store).objectStore(store).getAll()
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
          }),
        )
      db.close()
    }
    return JSON.stringify(values)
  })
  assert(roomKeys.size > 0)
  for (const key of [...offers, ...readers, ...Array.from(presence.values(), (e) => e.pubkey)]) {
    assert(!roomKeys.has(key), 'RTC signer reused for community signaling')
    assert(!storage.includes(key))
  }
  assert.doesNotMatch(storage, privateData)
  assert.deepEqual(errors, [])
  console.log('PASS fresh host and browser keys, no saved peer keys or fixture addresses')
} finally {
  await browser?.close()
  await Promise.all(children.map(stop))
  for (const socket of relay.clients) socket.terminate()
  relay.close()
  await rm(root, { recursive: true, force: true })
}
