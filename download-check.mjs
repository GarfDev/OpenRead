import { chromium } from 'playwright-core'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { formats } from './swarm.js'
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const p = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' })
  const requests = [],
    errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('request', (r) => {
    if (r.url().startsWith('http')) requests.push(r.url())
  })
  await p.context().setOffline(true)
  await p.goto(new URL('OpenRead.html', import.meta.url).href)
  await p.waitForSelector('html[data-ready=true]')
  assert.deepEqual(await p.locator('#type option').allTextContents(), ['All', ...formats])
  assert.equal(await p.locator('#reader, #readHint, #pdf, iframe, embed, object').count(), 0)
  for (const ext of formats) {
    const name = 'Bản mẫu.' + ext.toLowerCase()
    const bytes = Buffer.concat([Buffer.from('file-' + ext), Buffer.from([0, 255, 128])])
    await p.click('#add')
    await p.setInputFiles('#file', {
      name,
      mimeType: 'application/octet-stream',
      buffer: bytes,
    })
    await p.check('#rights')
    await p.click('#publish')
    const row = p.locator('#rows tr').filter({ has: p.getByRole('button', { name, exact: true }) })
    const [download] = await Promise.all([
      p.waitForEvent('download'),
      row.locator('.primary').click(),
    ])
    assert.equal(download.suggestedFilename(), name)
    assert.deepEqual(await readFile(await download.path()), bytes)
    assert(await p.isHidden('#details'))
    await row.locator('.title').click()
    assert.equal(await p.textContent('#bookName'), name)
    assert.equal(await p.textContent('#save'), 'Download')
    assert.equal(await p.locator('#details a').count(), 0)
    assert.equal(p.context().pages().length, 1)
    await p.click('#details [data-close]')
    await p.waitForSelector('#details', { state: 'hidden' })
    console.log('PASS', name)
  }
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
