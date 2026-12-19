// Run from the app root. Use --baseline only with the original 0.23.2 HTML.
// Real Chrome contexts, one user-approved loopback relay, no network fallback.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { privateRelay, replayArgs } from '../fixtures/private-relay.mjs'

const count = 10 // Test workload, not an application limit.
const full = (count * (count - 1)) / 2
const baseline = process.argv.includes('--baseline')
const more = process.argv.includes('--more')
const byDigest = process.argv.includes('--digest')
assert([baseline, more, byDigest].filter(Boolean).length <= 1)
const html = new URL('../../OpenRead.html', import.meta.url)
const hash = (data) => createHash('sha256').update(data).digest('hex')
const digest = hash(await readFile(html))
assert.equal(
  baseline,
  digest === '341697b8750b4bb0540c04361a738e51077f745f92745fbdd854e821078e4d3e',
)
const relay = await privateRelay()
const { errors } = relay
const attempts = new Map()
let member = 0

// Keep the original SDP and channel parameters. Only strip public ICE servers.
// Pair the two ends by reciprocal ICE fragments in memory, never in the log.
function observe(allowed) {
  globalThis.WebSocket = class extends WebSocket {
    constructor(url, ...args) {
      const target = new URL(url).href
      globalThis.wsAttempt(target === allowed)
      if (target !== allowed) throw Error('Unapproved relay')
      super(url, ...args)
    }
  }
  // Count provider actions without retaining signaling or file contents.
  const routing = (globalThis.routing = { puts: 0, queries: 0, replies: 0, records: 0 })
  const decoder = new TextDecoder()
  const count = (data, incoming) => {
    const bytes = new Uint8Array(data)
    if (bytes[0] !== 3 || bytes.length < 36) return
    const name = decoder.decode(bytes.subarray(2, 34))
    if (name.includes('providerPut') && !incoming) routing.puts++
    if (name.includes('providerGet') && !incoming) routing.queries++
    if (incoming && name.includes('@_response') && bytes.length < 2200) {
      const reply = decoder.decode(bytes.subarray(36))
      if (reply.includes('"events":[') && reply.includes('"contacts":[')) routing.replies++
      if (reply.includes('openread-provider-v1')) routing.records++
    }
  }
  const rows = []
  const fragment = (d) => d?.sdp.match(/^a=ice-ufrag:(\S+)/m)?.[1]
  globalThis.channels = () =>
    rows.map(({ pc, dc, ...r }) => ({
      ...r,
      open: pc.connectionState === 'connected' && dc?.readyState === 'open',
      loopback: pc.localDescription?.sdp.includes(' 127.0.0.1 '),
      state: pc.iceConnectionState,
      local: fragment(pc.localDescription),
      remote: fragment(pc.remoteDescription),
    }))
  globalThis.RTCPeerConnection = class extends globalThis.RTCPeerConnection {
    constructor(c) {
      super({ ...c, iceServers: [] })
      const row = { pc: this, id: rows.length }
      rows.push(row)
      this.addEventListener('signalingstatechange', () => {
        if (this.signalingState === 'have-local-offer') row.offer ??= Date.now()
        if (this.signalingState === 'have-remote-offer') row.incoming ??= Date.now()
      })
      this.addEventListener('datachannel', (e) => this.track(e.channel))
    }
    setConfiguration(c) {
      super.setConfiguration({ ...c, iceServers: [] })
    }
    track(dc) {
      const r = rows.find((x) => x.pc === this)
      r.dc = dc
      const send = dc.send.bind(dc)
      dc.send = (data) => {
        count(data, false)
        return send(data)
      }
      dc.addEventListener('message', ({ data }) => count(data, true))
      const opened = () => {
        r.end ??= Date.now()
      }
      if (dc.readyState === 'open') opened()
      dc.addEventListener('open', opened)
      dc.addEventListener('close', opened)
      return dc
    }
    createDataChannel(...args) {
      return this.track(super.createDataChannel(...args))
    }
    close() {
      rows.find((r) => r.pc === this).end ??= Date.now()
      super.close()
    }
  }
}

let browser
async function prepare() {
  const p = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' })
  const ctx = p.context()
  // Permission on a fake device exposes loopback ICE candidates without opening media.
  await ctx.grantPermissions(['local-network-access', 'microphone'])
  // The relay uses a different path per profile to avoid echoing its own events.
  const endpoint = relay.url + '/' + member++
  attempts.set(p, 0)
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('websocket', (ws) => {
    if (ws.url() !== endpoint) errors.push('unexpected WS')
  })
  await ctx.route(/^https?:/, (r) => {
    errors.push('HTTP')
    return r.abort()
  })
  await ctx.exposeFunction('wsAttempt', (ok) => {
    attempts.set(p, attempts.get(p) + 1)
    if (!ok) errors.push('unapproved WS')
  })
  await ctx.addInitScript(observe, endpoint)
  await p.goto(html.href + '#invite')
  await p.waitForSelector('#bootstrapUrl:focus')
  assert.equal(attempts.get(p), 0)
  await p.fill('#bootstrapUrl', endpoint)
  assert(!(await p.isChecked('#bootstrapConsent')) && !(await p.isChecked('#bootstrapRemember')))
  await p.check('#bootstrapConsent')
  return p
}
async function join(p) {
  await Promise.all([p.waitForEvent('domcontentloaded'), p.click('#bootstrapApply')])
  await p.waitForSelector('html[data-ready=true]')
  assert.equal(await p.evaluate(() => localStorage.getItem('openread.bootstrap')), null)
  return p
}
function peak(rows, field) {
  const times = []
  for (const row of rows)
    if (row[field]) {
      times.push([row[field], 1])
      if (row.end) times.push([row.end, -1])
    }
  let active = 0,
    max = 0
  for (const [, delta] of times.sort(([a], [b]) => a - b)) max = Math.max(max, (active += delta))
  return max
}
async function graph(pages) {
  const state = await Promise.all(pages.map((p) => p.evaluate(() => globalThis.channels())))
  const rows = state.flat()
  const edges = new Set(),
    channels = new Set()
  for (const [i, list] of state.entries())
    for (const c of list.filter((x) => x.open)) {
      const j = state.findIndex((other) =>
        other.some((x) => x.open && x.remote === c.local && x.local === c.remote),
      )
      if (j < 0 || i === j || !c.local || !c.remote) continue
      edges.add([Math.min(i, j), Math.max(i, j)].join('-'))
      channels.add(i + ':' + c.id + ':' + j)
    }
  const linked = (i, j) => edges.has([Math.min(i, j), Math.max(i, j)].join('-'))
  const degree = state.map((_, i) => state.filter((_, j) => linked(i, j)).length)
  const stats = {
    pcs: rows.length,
    loopback: rows.filter((r) => r.loopback).length,
    ice: Object.fromEntries(
      [...new Set(rows.map((r) => r.state))].map((s) => [
        s,
        rows.filter((r) => r.state === s).length,
      ]),
    ),
    offers: rows.filter((r) => r.offer).length,
    incoming: rows.filter((r) => r.incoming).length,
    peakOffers: peak(rows, 'offer'),
    peakNegotiations: peak(rows, 'incoming'),
    openChannels: rows.filter((r) => r.open).length,
    edges: edges.size,
    degree,
  }
  return { stats, linked, channels }
}
async function search(p, row, query = 'orchardneedle') {
  await p.fill('#query', query)
  await p.press('#query', 'Enter')
  await p.waitForSelector(row + ' .primary', { timeout: 45000 })
}

try {
  browser = await chromium.launch({ channel: 'chrome', args: replayArgs })
  console.log('run', JSON.stringify({ digest, chrome: browser.version(), count, full, baseline }))
  const pages = await Promise.all(Array.from({ length: count }, prepare))
  await join(pages[0])
  await Promise.all(pages.slice(1).map(join))
  await sleep(15000)
  const idle = await graph(pages)
  console.log('idle', JSON.stringify(idle.stats))
  assert.deepEqual(errors, [])
  assert(pages.every((p) => attempts.get(p) > 0))
  assert.equal(idle.channels.size, idle.stats.openChannels)
  assert.equal(idle.channels.size, 2 * idle.stats.edges)
  assert(idle.stats.degree.every((n) => n > 0))
  if (baseline) assert.equal(idle.stats.edges, full)
  else assert(idle.stats.edges < full)
  const ids = pages.map((_, i) => i).slice(1)
  const pair = ids
    .flatMap((i) => ids.map((j) => [i, j]))
    .find(([i, j]) => i !== j && idle.linked(0, i) && idle.linked(i, j) === baseline)
  assert(pair, 'need a reader with a non-neighbor distinct from the departing peer')
  const [reader, owner] = pair
  const p = pages[reader],
    seed = pages[owner]
  const bytes = Buffer.alloc(16 * 1024 * 1024 + 7, 65)
  const id = hash(bytes),
    row = 'tr[data-id="' + id + '"]'
  let first
  if (more) {
    // Force an actual dial. Volunteers may not introduce this source.
    await seed.click('#manageHosts')
    await seed.uncheck('#volunteer')
    await seed.click('#saveHosts')
    const visible = pages[0]
    const buffer = Buffer.from('Neighbor edition')
    first = 'tr[data-id="' + hash(buffer) + '"]'
    await visible.click('#add')
    await visible.setInputFiles('#file', {
      name: 'orchardneedle-first.txt',
      mimeType: 'text/plain',
      buffer,
    })
    await visible.check('#rights')
    await visible.click('#publish')
    await p.waitForSelector(first)
  }
  await seed.click('#add')
  await seed.setInputFiles('#file', {
    name: 'orchardneedle.txt',
    mimeType: 'text/plain',
    buffer: bytes,
  })
  assert(!(await seed.isChecked('#rights')) && !(await seed.isChecked('#remember')))
  await seed.check('#rights')
  await seed.click('#publish')
  await seed.waitForSelector('#upload', { state: 'hidden' })
  await sleep(1000)
  assert.equal((await graph(pages)).linked(reader, owner), baseline)
  assert.equal(await p.locator(row).count(), baseline ? 1 : 0)
  const begin = Date.now()
  if (more) {
    await search(p, first)
    await p.waitForSelector('#searchMore')
    await sleep(1500)
    assert.equal(await p.locator(row).count(), 0)
    assert(!(await graph(pages)).linked(reader, owner))
    await p.click('#searchMore')
    await p.waitForSelector(row + ' .primary', { timeout: 30000 })
    assert((await graph(pages)).linked(reader, owner))
    assert.equal(await p.locator(first).count(), 1)
    console.log('PASS explicit continuation connected to a non-volunteer after the first hit')
  } else if (byDigest) {
    await search(p, row, id)
    const published = await seed.evaluate(() => globalThis.routing)
    const readerStats = await p.evaluate(() => globalThis.routing)
    const linked = (await graph(pages)).linked(reader, owner)
    console.log('provider lookup', JSON.stringify({ published, readerStats, linked }))
    assert.equal(published.puts, 2)
    assert(
      readerStats.queries >= 2 && readerStats.queries <= 12 && readerStats.replies > 0 && linked,
    )
  } else await search(p, row)
  console.log(
    'search',
    JSON.stringify({ reader, owner, initialNeighbor: baseline, ms: Date.now() - begin }),
  )
  await p.click(row + ' .primary')
  assert(!(await p.isChecked('#reseed')))
  const download = p.waitForEvent('download', { timeout: 90000 })
  // Watch before clicking. Closing the entire context can outlast a loopback
  // download, so unload its page first and measure progress at that commit.
  await Promise.all([
    p.waitForFunction(
      () => {
        const n = globalThis.document.querySelector('#progress').value
        return n > 0 && n < 1
      },
      null,
      { polling: 5 },
    ),
    p.click('#download'),
  ])
  await pages[0].goto('about:blank', { waitUntil: 'commit' })
  const progress = await p.evaluate(() => globalThis.document.querySelector('#progress').value)
  await pages[0].context().close()
  console.log('departed', JSON.stringify({ member: 0, progress }))
  assert(progress > 0 && progress < 1, 'member must leave during the transfer')
  const file = await download
  assert.equal(hash(await readFile(await file.path())), id)
  console.log('verified', JSON.stringify({ bytes: bytes.length, id, ms: Date.now() - begin }))
  if (process.env.SPARSE_SCREENSHOT) await p.screenshot({ path: process.env.SPARSE_SCREENSHOT })
  pages[0] = await join(await prepare())
  await search(pages[0], row)
  const after = await graph(pages)
  let retained = 0
  for (const token of idle.channels) {
    const [from, , to] = token.split(':')
    if (from === '0' || to === '0') continue
    assert(after.channels.has(token), 'healthy idle channel lost: ' + token)
    retained++
  }
  assert(after.stats.degree[0] > 0)
  const cold = pages[0]
  await cold.click('#manageHosts')
  if (!(await cold.isVisible('#bootstrapOff'))) await cold.click('#bootstrapSettings summary')
  const before = attempts.get(cold)
  assert(before > 0)
  await Promise.all([cold.waitForEvent('domcontentloaded'), cold.click('#bootstrapOff')])
  await cold.waitForSelector('html[data-ready=true]')
  await cold.reload()
  await cold.waitForSelector('html[data-ready=true]')
  await cold.context().setOffline(true)
  await cold.waitForFunction(() => !navigator.onLine)
  await cold.context().setOffline(false)
  await cold.waitForFunction(() => navigator.onLine)
  await cold.fill('#query', 'orchardneedle')
  await cold.press('#query', 'Enter')
  await sleep(1500)
  assert.equal(await cold.evaluate(() => localStorage.getItem('openread.bootstrap')), 'off')
  assert.equal(attempts.get(cold), before)
  assert.equal(await cold.evaluate(() => globalThis.channels().length), 0)
  assert.deepEqual(errors, [])
  console.log(
    'PASS cold rejoin, approved WS only, no HTTP, persistent Off',
    JSON.stringify({ retained, after: after.stats }),
  )
} finally {
  await browser?.close()
  await relay.close()
}
