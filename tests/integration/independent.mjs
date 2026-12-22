// Run under loopback isolation with OPENREAD_HOST pointing to the test binary.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, writeFile, rm, unlink } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { verifyEvent } from 'nostr-tools/pure'
import { chromium } from 'playwright-core'
import { WebSocketServer } from 'ws'
import { connect, refused } from '../../interop/browser/native.mjs'

const hash = (b) => createHash('sha256').update(b).digest('hex')
const query = 'orchard' + randomUUID().slice(0, 8)
const name = query + '.txt',
  sample = Buffer.alloc(524325, 'Offline interop synthetic text. ')
const id = hash(sample),
  control = Buffer.from('Control remains readable.')
const relay = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 65536 })
await once(relay, 'listening')
const url = 'ws://127.0.0.1:' + relay.address().port
let signalBytes = 0
relay.on('connection', (socket) => {
  const subscriptions = new Map()
  socket.on('message', (data) => {
    signalBytes += data.length
    assert(
      !data.includes(query) &&
        !data.includes(id) &&
        !data.includes('sentinel.txt') &&
        !data.includes('v=0') &&
        !data.includes('synthetic text'),
    )
    const [action, arg, ...rest] = JSON.parse(data)
    if (action === 'REQ') {
      subscriptions.set(arg, rest)
      socket.send(JSON.stringify(['EOSE', arg]))
    } else if (action === 'CLOSE') subscriptions.delete(arg)
    else if (action === 'EVENT') {
      const event = arg
      assert([20744, 20745, 20746].includes(event.kind) && verifyEvent(event))
      socket.send(JSON.stringify(['OK', event.id, true, '']))
      for (const peer of relay.clients) if (peer !== socket) peer.emit('publish', event)
    }
  })
  socket.on('publish', (event) => {
    for (const [sub, filters] of subscriptions) {
      const matches = (filter) =>
        Object.entries(filter).every(([k, v]) => {
          if (k === 'kinds') return v.includes(event.kind)
          if (k === 'authors') return v.includes(event.pubkey)
          if (k === 'since') return event.created_at >= v
          if (k.startsWith('#'))
            return event.tags.some(([tag, value]) => k === '#' + tag && v.includes(value))
          return k === 'limit'
        })
      if (filters.some(matches)) socket.send(JSON.stringify(['EVENT', sub, event]))
    }
  })
})

const paced = process.argv.includes('--upload-budget')
const dir = await mkdtemp(join(tmpdir(), 'openread-independent-'))
let browser, host
try {
  await writeFile(join(dir, name), sample)
  await writeFile(join(dir, 'sentinel.txt'), control)
  browser = await chromium.launch({
    channel: 'chrome',
    args: [
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--allow-loopback-in-peer-connection',
      '--use-fake-device-for-media-stream',
    ],
  })
  const page = await browser.newPage({ serviceWorkers: 'block' })
  await page.context().grantPermissions(['microphone'])
  await page.route('**/*', (route) => route.abort())
  await page.route('http://127.0.0.1/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  )
  await page.goto('http://127.0.0.1/')
  console.log('Chrome', browser.version())
  host = spawn(
    resolve(process.env.OPENREAD_HOST || 'apps/host/target/debug/openread-host'),
    [
      '--share',
      dir,
      '--listen',
      '127.0.0.1:0',
      '--relay',
      url,
      '--p2p',
      '--scan-seconds',
      '2',
      ...(paced ? ['--upload-kib', '256'] : []),
    ],
    { stdio: ['ignore', paced ? 'pipe' : 'ignore', 'inherit'] },
  )
  await once(host, 'spawn')
  let address
  if (paced) {
    for await (const line of createInterface({ input: host.stdout })) {
      if (line.startsWith('Listening on ')) {
        address = new URL(line.slice(13))
        break
      }
    }
    assert.equal(address.hostname, '127.0.0.1')
  }
  const { request, textSearch } = await connect(page, url)
  const revision = await request('ping')
  assert.match(revision, /^[0-9a-f]{64}$/)
  const hits = await request('search', { query })
  assert.equal(hits.length, 1)
  const [hit] = hits
  assert.equal(hit.id, id)
  assert.equal(hit.name, name)
  assert.equal(hit.size, sample.length)
  if (textSearch) assert.deepEqual(await request('search2', { query }), hits)
  const book = await request('manifest', { id })
  for (const k of ['name', 'id', 'size']) assert.equal(book[k], hit[k])
  assert(Array.isArray(book.parts) && book.parts.length === Math.ceil(hit.size / 262144))
  async function read(piece) {
    const pieces = []
    for (const [index, part] of book.parts.entries()) {
      const chunk = await piece(index)
      assert.equal(chunk.length, Math.min(262144, hit.size - index * 262144))
      assert.equal(hash(chunk), part)
      pieces.push(chunk)
    }
    assert.equal(hash(Buffer.concat(pieces)), id)
    return pieces
  }
  const start = performance.now()
  const [pieces] = await Promise.all([
    read((index) => request('piece', { id, index })),
    paced &&
      read(async (index) => {
        const response = await fetch(new URL('/openread/v1/pieces/' + id + '/' + index, address))
        assert.equal(response.status, 200)
        return Buffer.from(await response.arrayBuffer())
      }),
  ])
  if (paced) {
    const elapsed = performance.now() - start
    const total = 2 * sample.length
    assert(total <= 262144 + (262144 * elapsed) / 1000)
    console.log('PASS HTTP + RTC verified bytes', total, 'elapsed ms', Math.round(elapsed))
  }
  console.log(
    'PASS search, search2=' + textSearch + ', manifest, pieces',
    pieces.map((p) => p.length),
    'SHA-256',
    id,
  )
  await unlink(join(dir, name))
  assert.equal(await request('piece', { id, index: 0 }), refused)
  await sleep(10000)
  const updated = await request('ping')
  assert.match(updated, /^[0-9a-f]{64}$/)
  assert.notEqual(updated, revision)
  assert.deepEqual(await request('search', { query }), [])
  if (textSearch) assert.deepEqual(await request('search2', { query }), [])
  assert.equal(await request('manifest', { id }), refused)
  assert.equal(await request('piece', { id, index: 2 }), refused)
  assert.deepEqual(await request('piece', { id: hash(control), index: 0 }), control)
  console.log(
    'PASS withdrawal: immediate refusal, revised catalog, no hits, no manifest, piece refused, control readable. Relay inbound bytes',
    signalBytes,
  )
} finally {
  await browser?.close()
  if (host?.pid && host.exitCode === null && host.signalCode === null) {
    host.kill()
    await once(host, 'exit')
  }
  for (const socket of relay.clients) socket.terminate()
  relay.close()
  await rm(dir, { recursive: true, force: true })
}
