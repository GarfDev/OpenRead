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
import { isolatedPage, launchChrome } from '../fixtures/private-relay.mjs'
import { WebSocketServer } from 'ws'

const exchange = process.env.ROTATION_EXCHANGE === '1'
const topic = 'openread-rtc-v1'
const name = 'quartz-orchard.txt'
const hash = (data) => createHash('sha256').update(data).digest('hex')
const row = (data) => 'tr[data-id="' + hash(data) + '"]'
const privateData = /candidate:|\b(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.|\[::1\]/i

export async function runRtcTest(test) {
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
  let browser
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
          if (event === topic) for (const hint of invalidHints()) send(socket, hint)
          if (!socket.index && event === topic) {
            readers.add(rules.find((rule) => rule.kinds.includes(20746))['#p'][0])
            for (const [index, hint] of presence) if (index !== 5 || showFifth) send(socket, hint)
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
      process.env.OPENREAD_HOST || './apps/host/target/debug/openread-host',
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

  try {
    browser = await launchChrome()
    const page = await isolatedPage(browser, url + '/0', errors)
    await page.context().grantPermissions(['microphone'])
    page.setDefaultTimeout(30000)
    await test({
      page,
      start,
      stop,
      readers,
      presence,
      offers,
      roomKeys,
      until,
      root,
      reveal() {
        showFifth = true
        for (const socket of relay.clients) if (!socket.index) send(socket, presence.get(5))
      },
    })
    assert.deepEqual(errors, [])
  } finally {
    await browser?.close()
    await Promise.all(children.map(stop))
    for (const socket of relay.clients) socket.terminate()
    relay.close()
    await rm(root, { recursive: true, force: true })
  }
}

async function discover({ page, start, stop, readers, presence, offers, roomKeys, until, reveal }) {
  const bytes = Buffer.from('A synthetic rotation fixture.\n'.repeat(90000))
  const misses = Array.from({ length: 4 }, (_, i) => Buffer.from('Synthetic miss ' + i))
  async function configure(enabled) {
    await page.click('#manageHosts')
    assert.equal(await page.inputValue('#hostAddresses'), '')
    await page.setChecked('#findRtc', enabled)
    await page.click('#saveHosts')
  }

  await Promise.all(misses.map((data, i) => start(i + 1, data)))
  await start(5, bytes)
  const target = presence.get(5)
  assert.equal(new Set([...presence.values()].map((e) => e.pubkey)).size, 5)
  await page.addInitScript(() => {
    globalThis.stats = { open: 0, pieces: 0, exchanges: 0, closed: 0 }
    globalThis.RTCPeerConnection = class extends globalThis.RTCPeerConnection {
      createDataChannel(label, ...args) {
        const dc = super.createDataChannel(label, ...args)
        if (label !== 'openread-rtc-v1') return dc
        dc.addEventListener('open', () => globalThis.stats.open++)
        dc.addEventListener('close', () => {
          globalThis.stats.open--
          globalThis.stats.closed++
        })
        // Keep a real piece outstanding during host arrival and a query change.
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
    }
  })
  await page.goto(new URL('../../OpenRead.html', import.meta.url).href)
  await page.waitForSelector('html[data-ready=true]')
  await Promise.all(misses.map((data) => page.waitForSelector(row(data))))
  await page.fill('#query', 'quartz')
  if (!exchange) {
    assert.equal(await page.locator(row(bytes)).count(), 0)
    assert.equal(offers.size, misses.length)
    assert(!offers.has(target.pubkey))
    reveal()
  }
  await page.waitForSelector(row(bytes))
  assert(offers.has(target.pubkey))
  assert.match(await page.textContent(row(bytes)), /Rust WebRTC/)
  if (exchange) assert(await page.evaluate(() => globalThis.stats.exchanges > 0))
  assert.equal(await page.evaluate(() => globalThis.stats.open), 5)
  console.log('PASS five simultaneous Rust hosts via', exchange ? 'peer exchange' : 'private relay')
  await page.click(row(bytes) + ' .primary')
  const extra = 'Another unrelated book'
  let sixth
  const [file] = await Promise.all([
    page.waitForEvent('download', { timeout: 45000 }),
    (async () => {
      await page.click('#download')
      await page.waitForFunction(() => globalThis.stats.pieces > 0)
      sixth = await start(6, extra)
      await page.fill('#query', 'absentbook')
    })(),
  ])
  assert.equal(file.suggestedFilename(), name)
  assert.equal(hash(await readFile(await file.path())), hash(bytes))
  await page.fill('#query', '')
  await page.waitForSelector(row(extra))
  await Promise.all(misses.map((data) => page.waitForSelector(row(data))))
  assert.equal(await page.evaluate(() => globalThis.stats.open), 6)
  assert.equal(await page.evaluate(() => globalThis.stats.closed), 0)
  console.log('PASS six simultaneous hosts, no forced closures, SHA-256 verified')
  const previous = presence.get(6).pubkey
  await stop(sixth)
  await page.waitForSelector(row(extra), { state: 'detached' })
  presence.delete(6)
  await start(6, extra)
  assert.notEqual(presence.get(6).pubkey, previous)
  await page.waitForSelector(row(extra))
  assert.equal(await page.evaluate(() => globalThis.stats.open), 6)
  assert.equal(await page.evaluate(() => globalThis.stats.closed), 1)
  await configure(false)
  assert.equal(readers.size, 1)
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
  console.log('PASS fresh host and browser keys, no saved peer keys or fixture addresses')
}

if (import.meta.main) await runRtcTest(discover)
