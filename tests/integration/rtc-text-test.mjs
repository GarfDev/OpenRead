// Offline Chrome ↔ Rust smoke. Use a fresh share and the unmodified standalone HTML.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyEvent } from 'nostr-tools/pure'
import { WebSocketServer } from 'ws'
import { isolatedPage, launchChrome } from '../fixtures/private-relay.mjs'

const name = 'fixture.txt'
const payload = Buffer.from('Synthetic reading sample.\n'.repeat(23000))
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const id = hash(payload)
const errors = []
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

// Observe the negotiated capability after decryption. Never log the SDP or keys.
function observe() {
  const audit = (globalThis.audit = { negotiated: [], catalog: 0, calls: [], replies: [] })
  const parse = JSON.parse
  JSON.parse = (...args) => {
    const value = parse(...args)
    if (value?.offer && typeof value.sdp === 'string')
      audit.negotiated.push(
        value.upp === 1 ? 'lookup' : value.textSearch === 1 ? 'search2' : 'search',
      )
    return value
  }
  const proto = globalThis.RTCPeerConnection.prototype
  const create = proto.createDataChannel
  proto.createDataChannel = function (label, ...args) {
    const dc = create.call(this, label, ...args)
    if (label !== 'openread-rtc-v1') return dc
    globalThis.rustConnection = this
    const calls = new Map()
    const send = dc.send.bind(dc)
    dc.send = (message) => {
      const request = parse(message)
      calls.set(request.seq, request)
      audit.calls.push(request)
      return send(message)
    }
    dc.addEventListener('message', (event) => {
      const frame = new DataView(event.data)
      const request = calls.get(frame.getUint32(0))
      // Withhold the catalog before the app can import it. All other messages
      // including searches, manifests and pieces reach the app unchanged.
      if (request?.op === 'catalog') {
        event.stopImmediatePropagation()
        audit.catalog++
      }
      if (request?.op === audit.negotiated[0]) {
        // This one-book response fits in a single final frame.
        const rows = parse(new TextDecoder().decode(new Uint8Array(event.data, 5)))
        audit.replies.push({
          seq: request.seq,
          flag: frame.getUint8(4),
          ids: rows.map((b) => b.id),
        })
      }
    })
    return dc
  }
}

let browser, child
const dir = await mkdtemp(join(tmpdir(), 'openread-rtc-text-'))
try {
  await writeFile(join(dir, name), payload)
  await writeFile(
    join(dir, 'openread.json'),
    JSON.stringify({
      [name]: {
        title: 'Đất nước đứng lên',
        author: 'Nguyễn Ngọc',
        publisher: 'Văn Học',
        language: 'vi',
        year: 2025,
        isbn: '0-306-40615-2',
      },
    }),
  )
  browser = await launchChrome()
  console.log('Chrome', browser.version())
  const page = await isolatedPage(browser, url, errors)
  await page.context().grantPermissions(['local-network-access', 'microphone'])
  const sockets = new Set()
  page.on('websocket', (ws) => sockets.add(ws.url()))
  await page.addInitScript(observe)
  await page.goto(new URL('../../OpenRead.html', import.meta.url).href)
  await page.waitForSelector('html[data-ready=true]')
  assert.equal(await page.inputValue('#hostAddresses'), '')
  child = spawn(
    process.env.OPENREAD_HOST || './apps/host/target/debug/openread-host',
    ['--share', dir, '--listen', '127.0.0.1:0', '--p2p', '--relay', url],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  )
  await once(child, 'spawn')
  await page.waitForFunction(() => globalThis.audit.catalog > 0)
  const row = page.locator('tr[data-id="' + id + '"]')
  assert.equal(await row.count(), 0)
  const op = process.env.EXPECT_LOOKUP || 'lookup'
  assert.deepEqual(await page.evaluate(() => globalThis.audit.negotiated), [op])
  console.log('PASS textSearch=1, catalog withheld, no synced match')

  for (const [input, wire, hit] of [
    ['ĐẤT NƯỚC', 'đất nước', true],
    ['nguyen nuoc hoc 2025', 'nguyen nuoc hoc 2025', true],
    ['Ngọc 2024', 'ngọc 2024', false],
    ['0-306-40615-2', '9780306406157', true],
  ]) {
    await page.fill('#query', '')
    await row.waitFor({ state: 'detached' })
    await page.fill('#query', input)
    await page.waitForFunction((query) => {
      const { calls, replies } = globalThis.audit
      const call = calls.find((c) => c.op === globalThis.audit.negotiated[0] && c.query === query)
      return call && replies.some((r) => r.seq === call.seq)
    }, wire)
    const { calls, replies } = await page.evaluate(() => globalThis.audit)
    const { seq } = calls.find((c) => c.op === op && c.query === wire)
    assert.deepEqual(
      replies.find((r) => r.seq === seq),
      { seq, flag: 1, ids: hit ? [id] : [] },
    )
    await row.waitFor({ state: hit ? 'visible' : 'detached' })
    if (hit) assert.match(await row.textContent(), /Rust WebRTC/)
    console.log('PASS', op, JSON.stringify(wire), 'hits', Number(hit))
  }

  await row.locator('.primary').click()
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#download')])
  assert.equal(file.suggestedFilename(), name)
  assert.equal(hash(await readFile(await file.path())), id)
  const { calls } = await page.evaluate(() => globalThis.audit)
  assert(!calls.some((c) => c.op === 'search'))
  assert(calls.some((c) => c.op === 'manifest' && c.id === id))
  assert(calls.some((c) => c.op === 'piece' && c.id === id))
  const pair = await page.evaluate(async () => {
    const pc = globalThis.rustConnection
    const stats = await pc.getStats()
    const transport = [...stats.values()].find(
      (s) => s.type === 'transport' && s.selectedCandidatePairId,
    )
    const selected = stats.get(transport.selectedCandidatePairId)
    const candidates = [stats.get(selected.localCandidateId), stats.get(selected.remoteCandidateId)]
    return {
      servers: pc.getConfiguration().iceServers.length,
      state: selected.state,
      types: candidates.map((c) => c.candidateType),
      addresses: candidates.map((c) => c.address),
    }
  })
  const local = Object.values(networkInterfaces())
    .flat()
    .map((a) => a.address)
  assert(
    pair.addresses.every((ip) => local.includes(ip)),
    'Non-local ICE address',
  )
  // Chrome can report a local interface address whose route is loopback.
  if (process.platform === 'darwin') {
    for (const ip of pair.addresses) {
      const args = ip.includes(':') ? ['-n', 'get', '-inet6', ip] : ['-n', 'get', ip]
      assert.match(execFileSync('/sbin/route', args, { encoding: 'utf8' }), /interface:\s+lo0\b/)
    }
    console.log('PASS selected ICE routes lo0/lo0')
  }
  assert.equal(pair.state, 'succeeded')
  assert.equal(pair.servers, 0)
  assert.deepEqual(pair.types, ['host', 'host'])
  assert.deepEqual([...sockets], [url + '/'])
  assert.deepEqual(errors, [])
  console.log('PASS RTC host/host, ICE servers 0, private WS only, no HTTP, SHA-256', id)
} finally {
  await browser?.close()
  if (child?.pid && child.exitCode === null && !child.signalCode) {
    const exit = once(child, 'exit')
    child.kill('SIGTERM')
    await exit
  }
  for (const socket of relay.clients) socket.terminate()
  relay.close()
  await rm(dir, { recursive: true, force: true })
}
