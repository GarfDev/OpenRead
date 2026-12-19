// Exercise the shipped UI with two real Chrome profiles. The test harness can
// remove ICE servers and forbid direct paths, but never supplies credentials.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { privateRelay } from '../fixtures/private-relay.mjs'
import { startTurn } from '../fixtures/turn-fixture.mjs'

const turn = await startTurn()
const relay = await privateRelay()
const name = 'local-turn.txt'
const bytes = Buffer.from('Synthetic TURN test.\n'.repeat(34000))
const sha = (data) => createHash('sha256').update(data).digest('hex')
const id = sha(bytes)

async function open(label) {
  const page = await relay.open(label, turn.urls)
  page.setDefaultTimeout(40000)
  await page.addInitScript(() => {
    globalThis.connections = []
    globalThis.iceErrors = []
    globalThis.RTCPeerConnection = class extends globalThis.RTCPeerConnection {
      constructor(config) {
        super(config)
        globalThis.connections.push(this)
        this.addEventListener('icecandidateerror', (e) => globalThis.iceErrors.push(e.errorCode))
      }
    }
  })
  await page.context().setOffline(true)
  await page.goto(new URL('../../OpenRead.html', import.meta.url).href)
  await page.waitForSelector('html[data-ready=true]')
  return page
}

async function configure(page, password) {
  await page.click('#manageHosts')
  if (!(await page.isVisible('#turnUrl'))) await page.click('#turnSettings summary')
  if (password) {
    await page.fill('#turnUrl', turn.urls)
    await page.fill('#turnUser', turn.username)
    await page.fill('#turnPassword', password)
    await page.click('#turnApply')
  } else {
    await page.click('#turnClear')
  }
  assert.match(await page.textContent('#turnStatus'), password ? /TURN enabled/ : /TURN is off/)
  assert.equal(await page.inputValue('#turnPassword'), '')
  const saved = await page.evaluate(() =>
    JSON.stringify([globalThis.localStorage, globalThis.sessionStorage]),
  )
  assert(!saved.includes(turn.credential) && !saved.includes(turn.username))
  await page.click('#hosts [data-close]')
}

async function selected(page) {
  return page.evaluate(async () => {
    const pairs = []
    for (const pc of globalThis.connections) {
      if (pc.connectionState !== 'connected') continue
      const stats = await pc.getStats()
      for (const transport of stats.values()) {
        if (!transport.selectedCandidatePairId) continue
        const pair = stats.get(transport.selectedCandidatePairId)
        const local = stats.get(pair.localCandidateId)
        const remote = stats.get(pair.remoteCandidateId)
        pairs.push({
          local: local.candidateType,
          remote: remote.candidateType,
          state: pair.state,
          sent: pair.bytesSent,
          received: pair.bytesReceived,
        })
      }
    }
    return pairs
  })
}

try {
  const pages = await Promise.all([open('a'), open('b')])
  const [a, b] = pages
  // Changes apply to new connections. Rejoin through the normal browser lifecycle.
  const offline = (value) => Promise.all(pages.map((page) => page.context().setOffline(value)))
  await Promise.all(pages.map((page) => configure(page, 'invalid-' + turn.credential)))
  await offline(false)
  await Promise.all(
    pages.map((page) => page.waitForFunction(() => globalThis.iceErrors.includes(401))),
  )
  for (const page of pages) assert.deepEqual(await selected(page), [])
  console.log('PASS wrong TURN credentials rejected, no direct connection')

  await offline(true)
  await Promise.all(pages.map((page) => configure(page, turn.credential)))
  await offline(false)
  await Promise.all(
    pages.map((page) => page.locator('#network').filter({ hasText: '1 peer' }).waitFor()),
  )
  await a.click('#add')
  await a.setInputFiles('#file', { name, mimeType: 'text/plain', buffer: bytes })
  await a.check('#rights')
  await a.click('#publish')
  await b.click('tr[data-id="' + id + '"] .primary')
  const [file] = await Promise.all([b.waitForEvent('download'), b.click('#download')])
  assert.equal(file.suggestedFilename(), name)
  assert.equal(sha(await readFile(await file.path())), id)
  const [[sender], [reader]] = await Promise.all(pages.map(selected))
  for (const pair of [sender, reader]) {
    assert.equal(pair.state, 'succeeded')
    assert.equal(pair.local, 'relay')
    assert.equal(pair.remote, 'relay')
  }
  assert(sender.sent >= bytes.length && reader.received >= bytes.length)
  console.log(
    'PASS selected relay-to-relay ICE pairs, sent/received',
    sender.sent,
    reader.received,
    'SHA-256',
    id,
  )

  await Promise.all(pages.map((page) => configure(page)))
  for (const page of pages) assert.equal((await selected(page)).length, 1)
  await offline(true)
  for (const page of pages)
    await page.evaluate(() => {
      globalThis.connections.length = 0
    })
  await offline(false)
  for (const page of pages) {
    await page.waitForFunction(() => globalThis.connections.length > 0)
    assert(
      await page.evaluate(() =>
        globalThis.connections.every((pc) => !pc.getConfiguration().iceServers.length),
      ),
    )
    assert.deepEqual(await selected(page), [])
  }
  assert.deepEqual(relay.errors, [])
  console.log('PASS clearing TURN preserves live connections and omits credentials on reconnection')
} finally {
  await relay.close()
  await turn.close()
}
