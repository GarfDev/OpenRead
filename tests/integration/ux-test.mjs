// Reader and seeder use fresh profiles, synthetic text and a loopback-only relay.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { privateRelay } from '../fixtures/private-relay.mjs'

const relay = await privateRelay()
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const files = [2021, 2022].map((year) =>
  Buffer.from(('Synthetic orchard ' + year + '\n').repeat(800)),
)
const row = (n) => '#rows tr[data-id="' + hash(files[n]) + '"]'

async function open(label) {
  const page = await relay.open(label)
  page.setDefaultTimeout(30000)
  if (label === 'reader')
    await page.addInitScript(() => {
      const proto = globalThis.RTCDataChannel.prototype
      const send = proto.send
      const decoder = new TextDecoder()
      globalThis.searchRequests = 0
      proto.send = function (data) {
        const bytes = new Uint8Array(data)
        if (bytes[0] === 3 && /find/i.test(decoder.decode(bytes.subarray(2, 34))))
          globalThis.searchRequests++
        return send.call(this, data)
      }
    })
  await page.goto(new URL('../../OpenRead.html', import.meta.url).href)
  await page.waitForSelector('html[data-ready=true]')
  return page
}

try {
  const reader = await open('reader')
  await reader.setViewportSize({ width: 320, height: 640 })
  await reader.selectOption('#language', 'vi')
  const focused = (selector) => reader.locator(selector).evaluate((el) => el.matches(':focus'))
  const seed = await open('seed')
  await seed.locator('#network').filter({ hasText: '1 peer' }).waitFor()
  assert.equal(await reader.textContent('#searchButton'), 'Tìm kiếm')
  await reader.click('#searchButton')
  assert.equal(await reader.locator('#rows tr').count(), 0)
  assert.equal(await reader.inputValue('#query'), '')
  assert.match(await reader.textContent('#searchPrivacy'), /có thể thấy/)
  await reader.fill('#query', 'orchard')
  await reader.click('#clearQuery')
  assert(await focused('#query'))
  await reader.waitForTimeout(400)
  assert.equal(await reader.evaluate(() => globalThis.searchRequests), 0)
  await reader.fill('#query', 'Missing book')
  await reader.keyboard.press('Enter')
  await reader.waitForFunction(() => globalThis.searchRequests > 0)
  assert(await focused('#query'))
  await reader.keyboard.press('Tab')
  assert(await focused('#clearQuery'))
  await reader.keyboard.press('Tab')
  assert(await focused('#searchButton'))
  await reader.keyboard.press('Tab')
  assert(await focused('#filterToggle'))
  await reader.click('#reset')
  assert.equal(await reader.inputValue('#query'), '')
  assert(await reader.locator('#query').evaluate((el) => el.matches(':focus')))
  await reader.click('#manageHosts')
  assert(await reader.isChecked('#findRtc'))
  assert.equal(await reader.locator('#replicaList li').count(), 0)
  await reader.click('#hosts [data-close]')
  for (const [i, buffer] of files.entries()) {
    await seed.click('#add')
    await seed.setInputFiles('#file', {
      name: 'orchard-' + (2021 + i) + '.txt',
      mimeType: 'text/plain',
      buffer,
    })
    await seed.fill('#bookTitle', 'The Blue Orchard')
    await seed.fill('#bookAuthor', 'Synthetic Author')
    await seed.click('#editionFields summary')
    await seed.fill('#bookYear', String(2021 + i))
    assert(!(await seed.isChecked('#rights')) && !(await seed.isChecked('#remember')))
    await seed.check('#rights')
    await seed.click('#publish')
    await seed.waitForSelector('#upload', { state: 'hidden' })
  }
  await reader.waitForSelector('#rows .work button')
  await reader.fill('#query', 'orchard-2021.txt')
  await reader.waitForSelector(row(0) + ' .primary')
  assert(await focused('#query'))
  await reader.dispatchEvent('#query', 'keydown', { key: 'Enter', isComposing: true })
  assert(await focused('#query'))
  await reader.keyboard.press('Enter')
  assert(await focused(row(0) + ' .title'))
  await reader.keyboard.press('Tab')
  assert(await focused(row(0) + ' .primary'))
  await reader.dispatchEvent('#status', 'change')
  assert(await focused(row(0) + ' .primary'))
  assert.equal(await reader.locator('dialog[open]').count(), 0)
  await reader.fill('#query', 'orchard')
  await reader.keyboard.press('Enter')
  assert(await focused('#rows .work button'))
  assert.equal(await reader.locator('#rows .edition').count(), 0)
  await reader.keyboard.press('Enter')
  assert(await focused('#rows .work button'))
  await reader.waitForSelector(row(1) + ' .primary')
  assert.equal(await reader.locator('#rows .edition').count(), 2)
  await reader.evaluate(() => globalThis.scrollTo(0, 0))
  const action = await reader.locator('#rows tr[data-id] .primary').first().boundingBox()
  assert(action.y + action.height <= 640)
  for (const lang of ['en', 'vi']) {
    await reader.selectOption('#language', lang)
    assert.equal(await reader.inputValue('#query'), 'orchard')
    assert.equal(await reader.locator('#rows .edition').count(), 2)
  }
  await reader.click(row(0) + ' .title')
  assert.equal(await reader.locator('#story').count(), 0)
  assert(await reader.isVisible('#hash'))
  assert(!(await reader.isChecked('#replicaRights')))
  assert(await reader.isDisabled('#replicaApprove'))
  await reader.check('#replicaRights')
  await reader.click('#replicaApprove')
  await reader.locator(row(0)).filter({ hasText: 'Bản sao trong phiên' }).waitFor()
  await reader.click(row(1) + ' .title')
  await reader.click('#save')
  assert(!(await reader.isChecked('#reseed')))
  await seed.context().setOffline(true)
  await reader
    .locator(row(1) + ' .seed')
    .filter({ hasText: '0' })
    .waitFor()
  await reader.click('#download')
  await reader.waitForSelector('#retry')
  assert(await reader.isDisabled('#retry'))
  assert.match(await reader.innerText(row(0)), /Bản sao trong phiên/)
  assert.equal(await reader.innerText(row(0) + ' .seed'), '1')
  await reader.click(row(0) + ' .title')
  await reader.click('#withdrawReplica')
  assert.doesNotMatch(await reader.innerText(row(0)), /Bản sao trong phiên/)
  await seed.context().setOffline(false)
  await reader.waitForSelector('#retry:enabled')
  await reader.click('#retry')
  assert(!(await reader.isChecked('#reseed')))
  const [file] = await Promise.all([reader.waitForEvent('download'), reader.click('#download')])
  assert.equal(hash(await readFile(await file.path())), hash(files[1]))
  assert(await reader.isHidden('#retry'))
  assert.deepEqual(relay.errors, [])
  console.log('PASS mobile editions, session replica withdrawal and retry of the selected digest')
} finally {
  await relay.close()
}
