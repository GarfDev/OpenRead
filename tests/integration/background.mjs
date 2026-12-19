/* global document, window */
import { replayArgs, isolateNetwork, privateRelay } from '../fixtures/private-relay.mjs'
import puppeteer from 'puppeteer-core'
import { writeFile, readFile, mkdtemp, rm, readdir } from 'node:fs/promises'
import { randomUUID, randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const dir = await mkdtemp(join(tmpdir(), 'openread-hidden-'))
const path = join(dir, 'isolated.html')
const html = await readFile('OpenRead.html', 'utf8')
assert(html.includes('openread-p2p-v3'))
await writeFile(path, html.replaceAll('openread-p2p-v3', randomUUID()))
const data = Buffer.from(randomBytes(2097159).toString('hex').slice(0, 2097159))
await writeFile(join(dir, 'fixture.md'), data)
const relay = await privateRelay()
const instances = []
const WAIT_MS = 60_000
const open = async (name) => {
  const browser = await puppeteer.launch({
    channel: 'chrome',
    pipe: true,
    args: replayArgs,
    // A hidden tab can take a full reconnect cycle to satisfy waitForFunction.
    protocolTimeout: WAIT_MS + 5000,
    ignoreDefaultArgs: [
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
  })
  instances.push(browser)
  const p = await browser.newPage()
  const session = await p.createCDPSession()
  await session.send('Browser.grantPermissions', { permissions: ['audioCapture'] })
  p.on('pageerror', (err) => relay.errors.push(err.message))
  await p.setBypassServiceWorker(true)
  await p.setRequestInterception(true)
  p.on('request', (request) => {
    if (!/^https?:/.test(request.url())) return request.continue()
    relay.errors.push('Unexpected HTTP request')
    return request.abort()
  })
  await p.evaluateOnNewDocument(isolateNetwork, { relayUrl: relay.url + '/' + name })
  await p.goto(pathToFileURL(path).href)
  await p.waitForSelector('html[data-ready=true]')
  return p
}
const wait = (p, sel, sub) =>
  p.waitForFunction(
    (s, v) => document.querySelector(s)?.textContent.includes(v),
    { timeout: WAIT_MS, polling: 500 },
    sel,
    sub,
  )
try {
  const [a, b] = await Promise.all([open('a'), open('b')])
  const dev = await b.createCDPSession()
  await dev.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: dir })
  await wait(a, '#network', '1 peer')
  await a.evaluate(() => {
    const slice = File.prototype.slice
    window.requests = []
    const gate = new Promise((resolve) => (window.release = resolve))
    File.prototype.slice = function (...args) {
      const part = slice.apply(this, args)
      window.requests.push(args[0])
      if (window.requests.length > 4) {
        const read = part.arrayBuffer.bind(part)
        part.arrayBuffer = async () => {
          await gate
          return read()
        }
      }
      return part
    }
  })
  await a.click('#add')
  await (await a.$('#file')).uploadFile(join(dir, 'fixture.md'))
  await a.click('#rights')
  await a.click('#publish')
  await wait(b, '#rows', 'fixture')
  await b.evaluate(() => {
    window.events = []
    for (const e of ['freeze', 'resume', 'visibilitychange'])
      document.addEventListener(e, () => window.events.push(e))
  })
  await b.evaluate(() =>
    Array.from(document.querySelectorAll('#rows tr'))
      .find((row) => row.querySelector('.title')?.textContent === 'fixture')
      .querySelector('.primary')
      .click(),
  )
  await a.browser().newPage()
  assert.equal(await a.evaluate(() => document.visibilityState), 'hidden')
  await b.click('#download')
  await wait(b, '#jobStatus', '4/9')
  await b.setOfflineMode(true)
  await wait(b, '#network', 'Offline')
  await b.browser().newPage()
  assert.equal(await b.evaluate(() => document.visibilityState), 'hidden')
  await dev.send('Page.setWebLifecycleState', { state: 'frozen' })
  console.log('4/9 pieces received. Offline and hidden for 35s')
  await a.evaluate(() => window.release())
  await new Promise((resolve) => setTimeout(resolve, 35000))
  await dev.send('Page.setWebLifecycleState', { state: 'active' })
  const events = await b.evaluate(() => window.events)
  console.log(events, await b.$eval('#jobStatus', (n) => n.textContent))
  assert(events.includes('freeze') && events.includes('resume'))
  await b.setOfflineMode(false)
  await wait(b, '#jobStatus', 'SHA-256 verified')
  console.log(
    'completion while',
    await b.evaluate(() => document.visibilityState),
    await b.$eval('#jobStatus', (n) => n.textContent),
  )
  assert.equal(await b.evaluate(() => document.visibilityState), 'hidden')
  const req = await a.evaluate(() => window.requests)
  console.log(
    'requests count',
    req.length,
    'first 4 verified pieces requested again',
    req.slice(4).filter((offset) => req.slice(0, 4).includes(offset)).length,
  )
  assert(!req.slice(4).some((offset) => req.slice(0, 4).includes(offset)))
  await new Promise((resolve) => setTimeout(resolve, 900))
  const downloaded = (await readdir(dir)).find(
    (file) => !['isolated.html', 'fixture.md'].includes(file),
  )
  assert.deepEqual(await readFile(join(dir, downloaded)), data)
  assert.equal(await a.evaluate(() => document.visibilityState), 'hidden')
  assert.deepEqual(relay.errors, [])
  console.log('PASS byte exact after freeze with a hidden seeder')
} finally {
  await Promise.all(instances.map((b) => b.close()))
  await relay.close()
  await rm(dir, { recursive: true, force: true })
}
