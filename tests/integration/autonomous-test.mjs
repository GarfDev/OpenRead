// Run under the loopback-only sandbox. Default 12 -> 6, --full 100 -> 50.
// --mixed uses a byte-pinned 1.0.1 in OpenRead-1.0.1.html on alternate profiles.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { launchChrome } from '../fixtures/private-relay.mjs'
import { datagrams, instrument, rendezvous } from '../fixtures/autonomous-relay.mjs'

const full = process.argv.includes('--full')
const mixed = process.argv.includes('--mixed')
// Reproduce the 1.5 memory layout without changing readers or byte accounting.
const compact = process.argv.includes('--compact')
const staggered = process.argv.includes('--staggered')
assert(!compact || (full && !mixed), '--compact requires --full and a single revision')
const count = full ? 100 : 12
const loss = process.argv.find((arg) => arg.startsWith('--loss='))
const departingCount = loss ? Number(loss.split('=')[1]) : count / 2
assert(
  !loss || (compact && [50, 70, 90].includes(departingCount)),
  'use --full --compact --loss=50|70|90',
)
const survivors = count - departingCount
const hash = (data) => createHash('sha256').update(data).digest('hex')
const html = new URL('../../OpenRead.html', import.meta.url)
const older = new URL('../../OpenRead-1.0.1.html', import.meta.url)
const digest = hash(await readFile(html))
const baseline = '6a9ee6a8990565936f95c7449d20ad2f7a3f8670eaa16f43f5deb7aa9ec2164f'
if (mixed) {
  assert.equal(hash(await readFile(older)), baseline)
  assert.notEqual(digest, baseline)
}
const query = 'orchidlantern'
const name = query + '-2022.txt'
const payload = Buffer.from('Quartz synthetic chapter 2022.\n'.repeat(2210))
const id = hash(payload)
const row = '#rows tr[data-id="' + id + '"]'
const orphan = Buffer.from('An unreplicated synthetic book')
const orphanId = hash(orphan)
const missing = 'elderberryneedle'
const replica = '#replicaList [data-state]'
const errors = [],
  members = [],
  jobs = []
const log = (o) => console.log(JSON.stringify(o))
const ready = 'html[data-ready=true]'
const now = () => performance.now()
const ms = (t) => Math.round(now() - t)
const searchBudget = 10000
const transferBudget = 20000

function guard() {
  assert.deepEqual(errors, [])
  if (process.platform !== 'darwin') {
    assert(!full, 'full scale requires the macOS memory guard')
    return
  }
  const free = Number(
    execFileSync('memory_pressure', ['-Q'], { encoding: 'utf8' }).match(/(\d+)%/)[1],
  )
  log({ free })
  assert(free >= 36, 'stop before memory pressure')
}

guard()
const relay = await rendezvous(
  [
    id,
    orphanId,
    query,
    missing,
    name,
    'Quartz synthetic chapter',
    orphan.toString(),
    payload.subarray(0, 30).toString('base64'),
    'openread-index-v1',
    'openread-provider-v1',
  ],
  errors,
)
const udp = datagrams(errors)
let browser
// Only auxiliary departing members share renderer processes. All reader,
// replica, Off and publisher contexts keep their own file: page.
const racks = []
const content = compact ? await readFile(html) : null
const addr = (i) => 'http://127.0.0.1:' + (41000 + i) + '/OpenRead.html'
async function rack(index) {
  const page = await browser.newPage({
    locale: 'en-US',
    serviceWorkers: 'block',
    viewport: { width: 640, height: 540 },
  })
  const c = page.context()
  const parent = 'http://127.0.0.1:' + (42000 + index) + '/rack'
  const urls = {}
  for (let i = 1; i < departingCount; i++) if (i % 4 === index) urls[addr(i)] = relay.a.url(i)
  const models = new Map()
  await c.grantPermissions(['microphone', 'local-network-access'])
  // Only document navigation to an assigned virtual origin is fulfilled locally.
  await c.route(/^https?:/i, (r) => {
    const q = r.request(),
      url = q.url().split('#')[0]
    if (
      q.isNavigationRequest() &&
      q.method() === 'GET' &&
      (url === parent || Object.hasOwn(urls, url))
    )
      return r.fulfill({
        contentType: 'text/html',
        body: url === parent ? '<title>Sessions</title>' : content,
      })
    errors.push('unapproved navigation/request')
    return r.abort()
  })
  const owner = (frame) => {
    while (frame && frame.url().startsWith('about:')) frame = frame.parentFrame()
    return models.get(frame?.url().split('#')[0])
  }
  await c.exposeBinding('dial', ({ frame }, ok) => {
    const m = owner(frame)
    if (!ok || !m) errors.push('unapproved WS')
    else m.dials++
  })
  await c.exposeBinding('meterPort', ({ frame }, token, port) =>
    udp.register(owner(frame).i, token, port),
  )
  await c.addInitScript({
    content: `(()=>{
   let href=location.href
   if(href.startsWith('about:')){try{href=parent.location.href}catch{}}
   const approved=(${JSON.stringify(urls)})[href.split('#')[0]]
   ;(${instrument.toString()})(approved)
 })()`,
  })
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('websocket', (s) => {
    if (!Object.values(urls).includes(s.url())) errors.push('wrong relay')
  })
  page.on('download', () => errors.push('unsolicited download'))
  page.setDefaultTimeout(20000)
  await page.goto(parent)
  return { page, models }
}
async function prepareDeparture(i) {
  const { page, models } = racks[i % 4]
  const url = addr(i)
  const m = { i, dials: 0 }
  models.set(url, m)
  await page.evaluate((url) => {
    const f = globalThis.document.createElement('iframe')
    f.src = url + '#invite'
    f.allow = 'microphone; local-network-access'
    f.width = 530
    f.height = 465
    f.name = url
    globalThis.document.body.append(f)
  }, url)
  const p = (m.p = await (await page.waitForSelector('iframe[name="' + url + '"]')).contentFrame())
  await p.waitForSelector(ready)
  await p.waitForSelector('#bootstrapUrl')
  assert.equal(m.dials, 0)
  assert(!(await p.isChecked('#bootstrapRemember')) && !(await p.isChecked('#bootstrapConsent')))
  await p.fill('#bootstrapUrl', relay.a.url(i))
  await p.check('#bootstrapConsent')
  return m
}

async function prepare(i) {
  if (compact && i > 0 && i < departingCount) return prepareDeparture(i)
  const endpoint = (i < departingCount ? relay.a : i === count - 2 ? relay.island : relay.b).url(i)
  const p = await browser.newPage({
    locale: 'en-US',
    serviceWorkers: 'block',
    ...(compact && { viewport: { width: 640, height: 540 } }),
  })
  const context = p.context()
  const m = { p, i, legacy: mixed && i % 2 === 1, dials: 0, downloads: 0, approved: false }
  await context.grantPermissions(['microphone', 'local-network-access'])
  await context.route(/^https?:/i, (r) => {
    errors.push('HTTP')
    return r.abort()
  })
  await context.exposeFunction('dial', (ok) => {
    m.dials++
    if (!ok) errors.push('unapproved WS')
  })
  await context.exposeFunction('meterPort', (offer, port) => udp.register(i, offer, port))
  await context.addInitScript(instrument, endpoint)
  p.setDefaultTimeout(20000)
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('websocket', (ws) => {
    if (ws.url() !== endpoint) errors.push('wrong relay')
  })
  p.on('download', () => {
    if (!m.approved || ++m.downloads !== 1) errors.push('unsolicited download')
  })
  await p.goto((m.legacy ? older : html).href + '#invite')
  await p.waitForSelector('#bootstrapUrl:focus')
  assert.equal(m.dials, 0)
  assert(!(await p.isChecked('#bootstrapRemember')) && !(await p.isChecked('#bootstrapConsent')))
  await p.fill('#bootstrapUrl', endpoint)
  await p.check('#bootstrapConsent')
  if (compact) await p.requestGC()
  return m
}
async function reload(p, action) {
  await Promise.all([p.waitForEvent('domcontentloaded'), p.click(action)])
  await p.waitForSelector(ready)
}
async function join({ p }) {
  if (compact && p.page) {
    try {
      await p.press('#bootstrapApply', 'Enter')
      await p.waitForFunction(
        () =>
          globalThis.location.hash === '' &&
          globalThis.document.documentElement.dataset.ready === 'true' &&
          !globalThis.document.querySelector('#hosts').open,
      )
    } catch (e) {
      log({
        errors,
        diagnostic: await p
          .evaluate(() => [
            globalThis.location.hash,
            globalThis.document.documentElement.dataset.ready,
            globalThis.document.querySelector('#bootstrapStatus')?.textContent,
            globalThis.document.querySelector('#bootstrapConsent')?.checked,
          ])
          .catch(() => []),
      })
      throw e
    }
  } else await reload(p, '#bootstrapApply')
  assert.equal(await p.evaluate(() => localStorage.getItem('openread.bootstrap')), null)
}
async function publish(p, file, buffer) {
  await p.click('#add')
  await p.setInputFiles('#file', { name: file, buffer, mimeType: 'text/plain' })
  assert(!(await p.isChecked('#rights')) && !(await p.isChecked('#remember')))
  await p.check('#rights')
  await p.click('#publish')
  await p.waitForSelector('#upload', { state: 'hidden' })
}
async function backup({ p }) {
  await join({ p })
  await p.click(row + ' .title')
  assert(!(await p.isChecked('#replicaRights')) && (await p.isDisabled('#replicaApprove')))
  await p.check('#replicaRights')
  await p.click('#replicaApprove')
  await p.click('#manageHosts')
  await p.waitForSelector(replica + '[data-state=ready]')
  assert.equal(await p.locator(replica).count(), 1)
  assert((await p.textContent(replica)).includes(name))
  await p.click('#hosts [data-close]')
  await p.click('tr[data-id="' + orphanId + '"] .title')
  assert(!(await p.isChecked('#replicaRights')) && (await p.isDisabled('#replicaApprove')))
  await p.click('#details [data-close]')
  assert((await p.evaluate(() => globalThis.readerTraffic())).pairs > 0)
}
async function disable(m) {
  const { p } = m
  await join(m)
  await p.waitForSelector(row)
  await p.click('#manageHosts')
  if (!(await p.isVisible('#bootstrapOff'))) await p.click('#bootstrapSettings summary')
  m.beforeOff = m.dials
  assert(m.beforeOff > 0)
  await reload(p, '#bootstrapOff')
}
async function checkOff(m) {
  const { p } = m
  await p.reload()
  await p.waitForSelector(ready)
  await p.context().setOffline(true)
  await p.waitForFunction(() => !navigator.onLine)
  await p.context().setOffline(false)
  await p.waitForFunction(() => navigator.onLine)
  await p.fill('#query', query)
  await p.press('#query', 'Enter')
  await sleep(1000)
  assert.equal(await p.evaluate(() => localStorage.getItem('openread.bootstrap')), 'off')
  assert.equal(m.dials, m.beforeOff)
  assert.equal((await p.evaluate(() => globalThis.readerTraffic())).pcs, 0)
  assert.equal(await p.locator(row).count(), 0)
}
async function request(m, reachable) {
  const { i, p, legacy } = m
  const r = { i, legacy, reachable, verified: false, searchMs: null, verifiedMs: null }
  assert.equal(m.dials, 0)
  const gross = relay.bytes() + udp.bytes()
  const start = now()
  await join(m)
  await p.fill('#query', query)
  const sent = now()
  await p.press('#query', 'Enter')
  try {
    await p.waitForSelector(row + ' .primary:enabled', { timeout: searchBudget })
    r.searchMs = ms(sent)
    r.coldMs = ms(start)
    r.searchBytes = relay.bytes(i) + udp.bytes(i)
    assert(reachable, 'isolated requester received a listing')
    await p.click(row + ' .primary')
    assert(!(await p.isChecked('#reseed')))
    assert((await p.textContent('#downloadName')).includes(name))
    m.approved = true
    const [file] = await Promise.all([
      p.waitForEvent('download', { timeout: transferBudget }),
      p.click('#download'),
    ])
    const data = await readFile(await file.path())
    assert.equal(hash(data), id)
    assert.equal(file.suggestedFilename(), name)
    r.verifiedMs = ms(start)
    r.verified = true
  } catch (e) {
    if (e.name !== 'TimeoutError') throw e
    r.timeout = r.searchMs === null ? 'search' : 'download'
  }
  m.approved = false
  r.endMs = ms(start)
  r.searchEndMs = r.searchMs ?? ms(sent)
  // Sample immediately after verification or timeout. WS includes HTTP upgrade.
  r.ws = relay.bytes(i)
  r.udp = udp.bytes(i)
  r.searchBytes ??= r.ws + r.udp
  r.windowControl = relay.bytes() + udp.bytes() - gross - (r.verified ? payload.length : 0)
  const stats = await p.evaluate(() => globalThis.readerTraffic())
  assert(m.dials > 0 && r.ws > 0)
  if (r.verified)
    assert(stats.pairs > 0 && stats.received >= payload.length && r.udp >= payload.length)
  if (!reachable) assert.equal(stats.pairs, 0)
  r.control = r.ws + r.udp - (r.verified ? payload.length : 0)
  assert(Number.isSafeInteger(r.control) && r.control >= 0)
  jobs.push(r)
  log({ job: r, ...stats })
  assert.equal(m.downloads, Number(r.verified))
  if (r.verified) {
    await p.click(row + ' .title')
    assert.match(await p.textContent('#toggle'), /I have permission/)
    await p.click('#details [data-close]')
    await p.click('#manageHosts')
    assert.equal(await p.locator(replica).count(), 0)
    await p.click('#hosts [data-close]')
  }
}

function summary(items) {
  function p95(key) {
    const values = items
      .map((r) => r[key])
      .filter(Number.isFinite)
      .sort((a, b) => a - b)
    return values[Math.ceil(values.length * 0.95) - 1] ?? null
  }
  const verified = items.filter((r) => r.verified).length
  return {
    requests: items.length,
    verified,
    miss: items.length - verified,
    hit: items.filter((r) => r.searchMs !== null).length,
    searchP95: p95('searchMs'),
    searchEndP95: p95('searchEndMs'),
    coldHitP95: p95('coldMs'),
    verifiedP95: p95('verifiedMs'),
    endP95: p95('endMs'),
    searchBytesP95: p95('searchBytes'),
    controlP95: p95('control'),
    withinBudget: items.filter((r) => r.control <= 32768).length,
    windowControlP95: p95('windowControl'),
  }
}
try {
  browser = await launchChrome()
  if (compact) for (let j = 0; j < 4; j++) racks.push(await rack(j))
  log({
    digest,
    legacy: mixed ? baseline : null,
    count,
    departingCount,
    survivors,
    staggered,
    chrome: browser.version(),
    id,
    bytes: payload.length,
    searchBudget,
    transferBudget,
  })
  for (let i = 0; i < count; i += 4) {
    members.push(
      ...(await Promise.all(
        Array.from({ length: Math.min(count - i, 4) }, (_, n) => prepare(i + n)),
      )),
    )
    guard()
  }
  if (compact) {
    const departed = members.slice(1, departingCount)
    assert.equal(new Set(departed.map((m) => new URL(m.p.url()).origin)).size, departingCount - 1)
    log({
      readySessions: members.length,
      topLevel: browser.contexts().length - racks.length,
      embedded: departed.length,
      groups: racks.length,
      restrictedNavigation: true,
    })
  }
  await join(members[0])
  await publish(members[0].p, name, payload)
  await publish(members[0].p, missing + '.txt', orphan)
  await backup(members[departingCount])
  await backup(members[departingCount + 1])
  const off = members.at(-1)
  await disable(off)
  // A quiet viewer in a large burst need not neighbor a seeder on the sparse ring.
  // In the staggered variant establish the live control first, and recheck
  // it after the crowd joins. No surviving cold reader has connected yet.
  if (staggered) {
    await join(members[1])
    await members[1].p.waitForSelector(row)
  }
  for (let i = staggered ? 2 : 1; i < departingCount; i += 4) {
    await Promise.all(members.slice(i, Math.min(i + 4, departingCount)).map(join))
    guard()
  }
  // Observe the idle departure separately. Keep the assertion but let a
  // missing idle listing produce a cold and recovery transcript as well.
  let idleVisible = true
  try {
    await members[1].p.waitForSelector(row)
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error
    idleVisible = false
  }
  log({
    idleVisible,
    staggered,
    idle: await members[1].p.evaluate(() => globalThis.readerTraffic()),
  })
  assert(members.slice(0, departingCount).every((m) => m.dials > 0))
  log({
    before: count,
    approvedCopies: 2,
    off: 1,
    cold: survivors - 3,
    departing: departingCount,
    relay: { ...relay.counters },
    ws: relay.bytes(),
    udp: udp.bytes(),
  })
  relay.a.drop()
  const departing = compact
    ? [members[0].p, ...racks.map((x) => x.page)]
    : members.slice(0, departingCount).map((m) => m.p)
  await Promise.all(departing.map((p) => p.context().close()))
  assert.equal(browser.contexts().length, survivors)
  await checkOff(off)
  guard()
  for (const m of members.slice(departingCount + 2, -1)) {
    await request(m, m.i !== count - 2)
    guard()
  }
  // A missing book on the connected bus differs from a disconnected reader.
  // Keep this negative control outside the scheduled cold request population.
  const sample = jobs.find((r) => r.verified)
  if (sample) {
    const p = members[sample.i].p
    await p.fill('#query', missing)
    await p.press('#query', 'Enter')
    await sleep(2000)
    assert.equal(await p.locator('tr[data-id="' + orphanId + '"] .primary').count(), 0)
    log({ orphan: 'no download action after 2s', excluded: true })
  }
  assert.deepEqual(errors, [])
  assert.equal(off.dials, off.beforeOff)
  const reachable = summary(jobs.filter((r) => r.reachable))
  const isolated = summary(jobs.filter((r) => !r.reachable))
  assert.equal(reachable.requests, survivors - 4)
  assert.equal(isolated.requests, 1)
  const targets = {
    sha: reachable.verified / reachable.requests >= 0.95,
    search: reachable.searchEndP95 < 2000,
    control: reachable.controlP95 <= 32768,
  }
  log({
    after: survivors,
    reachable,
    isolated,
    all: summary(jobs),
    targets,
    relay: relay.counters,
    ws: relay.bytes(),
    udp: udp.bytes(),
    dropped: udp.dropped,
    errors,
    off: true,
  })
  assert(targets.sha, 'reachable SHA completion below 95%')
  // Start a new window only after freezing all cold results, including the miss.
  if (process.argv.includes('--heal')) {
    const island = members.at(-2)
    assert.equal(jobs.at(-1).verified, false)
    const started = now()
    relay.heal()
    const p = island.p
    await p.waitForSelector(row + ' .primary:enabled', { timeout: 45000 })
    const visibleMs = ms(started)
    await p.click(row + ' .primary')
    assert(!(await p.isChecked('#reseed')))
    island.approved = true
    const [file] = await Promise.all([p.waitForEvent('download'), p.click('#download')])
    island.approved = false
    const verified = hash(await readFile(await file.path()))
    assert.equal(verified, id)
    assert.equal(island.downloads, 1)
    assert.equal(off.dials, off.beforeOff)
    assert.deepEqual(errors, [])
    log({ healed: true, visibleMs, verifiedMs: ms(started), verified, isolatedColdMiss: true })
  }
  assert(idleVisible, 'idle control did not receive the listing before departure')
} finally {
  await browser?.close()
  relay.close()
  udp.close()
}
