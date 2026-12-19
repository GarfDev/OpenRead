/* global document, innerWidth, RTCPeerConnection, window */
import { chromium, firefox, webkit } from 'playwright-core'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, writeFile, mkdtemp, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const temp = await mkdtemp(join(tmpdir(), 'openread-cross-'))
const path = join(temp, 'test.html')
const html = await readFile('OpenRead.html', 'utf8')
assert(html.includes('openread-p2p-v3'))
await writeFile(path, html.replaceAll('openread-p2p-v3', randomUUID()))
const browsers = []
const appData = join(temp, 'fx-app'),
  localData = join(temp, 'fx-local')
await Promise.all([mkdir(appData), mkdir(localData)])
const data = Buffer.from(randomBytes(1048583).toString('hex').slice(0, 1048583))
const name = 'Transfer test.md'
async function open(engine) {
  const b = await engine.launch(
    engine === chromium
      ? { channel: 'chrome' }
      : engine === firefox
        ? { env: { ...process.env, MOZ_APP_DATA: appData, MOZ_LOCAL_APP_DATA: localData } }
        : {},
  )
  browsers.push(b)
  const p = await b.newPage({ viewport: { width: 390, height: 844 } })
  p.setDefaultTimeout(15000)
  p.on('pageerror', (e) => {
    console.error(engine.name(), e.message.slice(0, 130))
    process.exitCode = 1
  })
  await p.goto(pathToFileURL(path).href)
  await p.waitForSelector('html[data-ready=true]')
  console.log(
    engine.name(),
    b.version(),
    await p.evaluate(() => ({
      rtc: typeof RTCPeerConnection,
      fits: document.documentElement.scrollWidth <= innerWidth,
      status: document.querySelector('#network').textContent,
      notice: document.querySelector('#notice').textContent,
    })),
  )
  const [sample] = await Promise.all([
    p.waitForEvent('download'),
    p.locator('#rows .primary').first().click(),
  ])
  assert((await readFile(await sample.path())).length > 0)
  console.log(engine.name(), 'local download OK')
  return p
}
try {
  const opened = await Promise.allSettled([chromium, firefox, webkit].map(open))
  for (const r of opened)
    if (r.status === 'rejected') {
      console.error(r.reason.message.slice(0, 420))
      process.exitCode = 1
    }
  const a = opened[0].value
  const others = opened
    .slice(1)
    .filter((r) => r.status === 'fulfilled')
    .map((r) => r.value)
  await a.evaluate(() => {
    const slice = File.prototype.slice
    const gate = new Promise((resolve) => {
      window.release = resolve
    })
    File.prototype.slice = function (...args) {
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
  await a.setInputFiles('#file', { name, mimeType: 'application/octet-stream', buffer: data })
  await a.check('#rights')
  await a.click('#publish')
  const outage = async () => {
    try {
      await Promise.all(
        others.map((p) =>
          p.waitForFunction(
            () => document.querySelector('#jobStatus').textContent.includes('4/5'),
            null,
            { timeout: 50000 },
          ),
        ),
      )
      await a.context().setOffline(true)
      await Promise.all(
        others.map((p) =>
          p.waitForFunction(
            () => document.querySelector('#jobStatus').textContent.includes('Waiting for sources'),
            null,
            { timeout: 20000 },
          ),
        ),
      )
      console.log('Both clients waiting at 4/5 with the seed offline')
      await new Promise((resolve) => setTimeout(resolve, 35000))
    } finally {
      await a.evaluate(() => window.release())
      await a.context().setOffline(false)
    }
  }
  const results = await Promise.allSettled([
    outage(),
    ...others.map(async (p) => {
      const label = p.context().browser().browserType().name()
      const row = p.locator('#rows tr').filter({ hasText: name.slice(0, -3) })
      try {
        await row.locator('.primary').click({ timeout: 40000 })
        const [download] = await Promise.all([
          p.waitForEvent('download', { timeout: 110000 }),
          p.click('#download'),
        ])
        assert.deepEqual(await readFile(await download.path()), data)
        await p.waitForFunction(() =>
          document.querySelector('#jobStatus').textContent.includes('SHA-256 verified'),
        )
        console.log(label, 'PASS P2P', await p.textContent('#jobStatus'))
        assert.equal(await p.textContent('#notice'), '')
        await p.reload()
        await row.getByText('Downloaded', { exact: true }).waitFor({ timeout: 6000 })
        const [again] = await Promise.all([
          p.waitForEvent('download'),
          row.locator('.primary').click(),
        ])
        assert.deepEqual(await readFile(await again.path()), data)
        console.log(label, 'PASS restored after reload')
      } finally {
        console.log(
          label,
          await p.textContent('#network'),
          await p.textContent('#notice'),
          await p.textContent('#jobStatus'),
        )
      }
    }),
  ])
  for (const result of results)
    if (result.status === 'rejected') {
      console.error(result.reason.message.slice(0, 280))
      process.exitCode = 1
    }
} finally {
  await Promise.all(browsers.map((b) => b.close()))
  await rm(temp, { recursive: true, force: true })
}
