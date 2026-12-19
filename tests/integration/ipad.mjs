/* global document, window, indexedDB, innerWidth, matchMedia */
import { chromium, webkit, devices } from 'playwright-core'
import { randomUUID, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

// WebKit emulation only. A real iPad check also needs Safari and a paired device.
const app = await readFile('OpenRead.html', 'utf8')
assert(app.includes('openread-p2p-v3'))
const namespace = randomUUID()
const html = app.replaceAll('openread-p2p-v3', namespace)
const key = namespace + '-pending'
const url = 'https://openread.invalid/'
const bytes = Buffer.from(
  randomBytes(4 * 262144 + 7)
    .toString('hex')
    .slice(0, 4 * 262144 + 7),
)
const name = 'Two paths through the orchard.md'
const errors = []
const chrome = await chromium.launch({ channel: 'chrome' })
const safariEngine = await webkit.launch()
async function open(browser, options = {}) {
  const page = await browser.newPage(options)
  page.setDefaultTimeout(45000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html;charset=utf-8', body: html }),
  )
  await page.goto(url)
  await page.waitForSelector('html[data-ready=true]')
  return page
}
async function layout(page, device) {
  await page.setViewportSize(devices[device].viewport)
  assert(
    await page.evaluate(() => 'ontouchstart' in window && matchMedia('(pointer:coarse)').matches),
  )
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), device)
  await page.evaluate(() => {
    window.touched = false
    document.addEventListener(
      'touchstart',
      () => {
        window.touched = true
      },
      { once: true },
    )
  })
  await page.tap('#guide')
  assert(await page.evaluate(() => window.touched))
  assert(await page.isVisible('#gettingStarted'))
  await page.tap('#gettingStarted [data-close]')
  console.log('PASS WebKit touch layout', device)
}
try {
  const [a, b] = await Promise.all([open(chrome), open(safariEngine, devices['iPad Pro 11'])])
  console.log('Desktop WebKit', safariEngine.version(), 'emulating iPad')
  await layout(b, 'iPad Pro 11')
  await layout(b, 'iPad Pro 11 landscape')
  await layout(b, 'iPad Mini')
  await b.selectOption('#theme', 'dark')
  await b.selectOption('#language', 'vi')
  await layout(b, 'iPad Mini landscape')
  await b.selectOption('#language', 'en')
  await a.evaluate(() => {
    const slice = File.prototype.slice
    const gate = new Promise((resolve) => {
      window.release = resolve
    })
    window.requests = []
    File.prototype.slice = function (...args) {
      window.requests.push(args[0])
      const blob = slice.apply(this, args)
      if (args[0] === 1048576) {
        const read = blob.arrayBuffer.bind(blob)
        blob.arrayBuffer = async () => {
          await gate
          return read()
        }
      }
      return blob
    }
  })
  await a.click('#add')
  await a.setInputFiles('#file', { name, mimeType: 'application/octet-stream', buffer: bytes })
  await a.check('#rights')
  await a.click('#publish')
  const row = b.locator('#rows tr').filter({ hasText: name.slice(0, -3) })
  await row.locator('.primary').tap()
  await b.tap('#download')
  await b.waitForFunction(() => document.querySelector('#jobStatus').textContent.includes('4/5'))
  await a.context().setOffline(true)
  await b.waitForFunction(() =>
    document.querySelector('#jobStatus').textContent.includes('Waiting for sources'),
  )
  // Simulate one corrupt disk record, then reload the same tab without a seed.
  await b.evaluate(async (dbName) => {
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open(dbName)
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
    await new Promise((resolve, reject) => {
      const tx = db.transaction('books', 'readwrite')
      const store = tx.objectStore('books')
      const r = store.getAll()
      r.onsuccess = () => {
        if (r.result.length !== 4) {
          tx.abort()
          return
        }
        const piece = r.result.find((x) => x.id[2] === 0)
        piece.bytes[0] ^= 1
        store.put(piece)
      }
      tx.oncomplete = resolve
      tx.onabort = () => reject(Error('Expected four committed pieces'))
    })
    db.close()
  }, key)
  await b.reload()
  await b.waitForFunction(() => document.querySelector('#jobStatus').textContent.includes('3/5'))
  assert.equal(await b.inputValue('#theme'), 'dark')
  console.log('PASS restored three valid pieces and discarded the corrupt one')
  await a.evaluate(() => {
    window.requests = []
    window.release()
  })
  const done = b.waitForEvent('download', { timeout: 90000 })
  await a.context().setOffline(false)
  const file = await done
  assert.deepEqual(await readFile(await file.path()), bytes)
  assert.equal(file.suggestedFilename(), name)
  const requested = await a.evaluate(() => window.requests)
  assert.deepEqual(
    [...new Set(requested)].sort((x, y) => x - y),
    [0, 1048576],
  )
  await b.waitForFunction((k) => !sessionStorage.getItem(k), key)
  assert.match(await row.textContent(), /Downloaded/)
  assert.deepEqual(errors, [])
  console.log(
    'PASS recovered over WebRTC, fetched only the damaged and missing pieces, exact download, no sharing',
  )
} finally {
  await Promise.all([chrome.close(), safariEngine.close()])
}
