// Run inside loopback isolation. See protocol/host-wire.md. No production reader imports.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, writeFile, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { verifyEvent } from 'nostr-tools/pure'
import { connect, sha256 } from './index.js'
import { WebSocketServer } from 'ws'

const bytes = Buffer.from('Synthetic example.\n'.repeat(30000))
const id = createHash('sha256').update(bytes).digest('hex')
const name = 'orchard.txt'
const dir = await mkdtemp(join(tmpdir(), 'openread-sdk-'))
const relay = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 32768 })
const seen = new Set()
const kinds = new Set()
const hostPath = process.env.OPENREAD_HOST || './apps/host/target/debug/openread-host'
let adapter, host, reader
try {
  await once(relay, 'listening')
  const url = 'ws://127.0.0.1:' + relay.address().port
  relay.on('connection', (client) => {
    client.on('error', () => client.terminate())
    client.on('message', (raw) => {
      try {
        const [op, event, ...filters] = JSON.parse(raw)
        if (op === 'REQ') {
          client.subscription = event
          client.filters = filters
          return
        }
        if (
          op !== 'EVENT' ||
          ![20744, 20745, 20746].includes(event.kind) ||
          seen.size >= 64 ||
          seen.has(event.id) ||
          !verifyEvent(event)
        )
          return
        seen.add(event.id)
        kinds.add(event.kind)
        for (const peer of relay.clients) {
          if (
            client === peer ||
            !peer.filters?.some(
              (f) =>
                f.kinds?.includes(event.kind) &&
                event.tags.some(([k, v]) => f['#' + k]?.includes(v)),
            )
          )
            continue
          peer.send(JSON.stringify(['EVENT', peer.subscription, event]))
        }
      } catch {
        client.terminate()
      }
    })
  })

  const file = join(dir, name)
  await writeFile(file, bytes)
  await writeFile(
    join(dir, 'openread.json'),
    JSON.stringify({
      [name]: { title: 'Đất nước', author: 'Nguyễn Ngọc', publisher: 'Văn Học', year: 2025 },
    }),
  )
  const calls = []
  function createPeer() {
    adapter = spawn(join(dirname(hostPath), 'sdk-loopback'), [], {
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    const lines = createInterface({ input: adapter.stdout })
    const channel = {
      send(text) {
        calls.push(JSON.parse(text).op)
        adapter.stdin.write(text + '\n')
      },
      close() {
        adapter.stdin.end()
      },
    }
    const fail = () => channel.onerror?.()
    adapter.on('error', fail)
    adapter.stdin.on('error', fail)
    adapter.on('exit', () => channel.onclose?.())
    return {
      createDataChannel: () => channel,
      async createOffer() {
        const [line] = await once(lines, 'line')
        return { type: 'offer', sdp: JSON.parse(line) }
      },
      setLocalDescription(offer) {
        this.localDescription = offer
        this.iceGatheringState = 'complete'
      },
      setRemoteDescription(answer) {
        lines.on('line', (line) => {
          const value = JSON.parse(line)
          if (value === true) {
            channel.readyState = 'open'
            channel.onopen()
          } else channel.onmessage({ data: Uint8Array.from(value).buffer })
        })
        adapter.stdin.write(JSON.stringify(answer) + '\n')
      },
      close: () => channel.close(),
    }
  }
  host = spawn(
    hostPath,
    ['--listen', '127.0.0.1:0', '--share', dir, '--p2p', '--relay', url, '--scan-seconds', '2'],
    { stdio: 'ignore' },
  )
  await once(host, 'spawn')
  reader = await connect({ relay: url, createPeer })
  assert.equal(reader.textSearch, true)
  assert.deepEqual(kinds, new Set([20744, 20745, 20746]))
  console.log('PASS signed signaling', ...kinds, 'textSearch=1')
  const revision = await reader.ping()
  const books = await reader.search('dat nguyen hoc 2025')
  assert.deepEqual(
    books.map((b) => b.id),
    [id],
  )
  assert.deepEqual(
    (await reader.search('orchard', { legacy: true })).map((b) => b.id),
    [id],
  )
  assert.deepEqual(await reader.search('unrelated'), [])
  const data = await reader.download(books[0])
  assert.equal(await sha256(data), id)
  assert.equal(data.length, bytes.length)
  assert.deepEqual(calls, [
    'ping',
    reader.upp ? 'lookup' : 'search2',
    'search',
    reader.upp ? 'lookup' : 'search2',
    'manifest',
    'piece',
    'piece',
    'piece',
  ])
  console.log('PASS', calls.join(' '), data.length, 'bytes SHA-256', id)
  const pinned = await reader.manifest(id)
  await unlink(file)
  const start = Date.now()
  while ((await reader.ping()) === revision) {
    assert(Date.now() - start < 12000, 'Rescan timeout')
    await delay(500)
  }
  assert.deepEqual(await reader.search(id), [])
  await assert.rejects(reader.manifest(id), /Unavailable/)
  await assert.rejects(reader.piece(pinned, 0), /Unavailable/)
  console.log(
    'PASS revised ping, digest miss, manifest and pinned piece unavailable after withdrawal',
  )
} finally {
  reader?.close()
  for (const child of [adapter, host]) {
    if (!child?.pid || child.exitCode !== null || child.signalCode) continue
    const done = once(child, 'exit')
    child.kill()
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
    await done
    clearTimeout(timer)
  }
  for (const peer of relay.clients) peer.terminate()
  relay.close()
  await rm(dir, { recursive: true, force: true })
}
