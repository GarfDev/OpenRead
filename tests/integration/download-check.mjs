import { fixture } from '../fixtures/files.mjs'
import { chromium } from 'playwright-core'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { formats } from '../../apps/web/swarm.js'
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
  await p.goto(new URL('../../OpenRead.html', import.meta.url).href)
  await p.waitForSelector('html[data-ready=true]')
  assert.deepEqual(await p.locator('#type option').allTextContents(), ['All', ...formats])
  assert.equal(await p.locator('#reader, #readHint, #pdf, iframe, embed, object').count(), 0)
  await p.click('#add')
  await p.setInputFiles('#file', {
    name: 'Disguised.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('MZ inert placeholder'),
  })
  await p.check('#rights')
  await p.click('#publish')
  await p.getByText('File blocked.', { exact: false }).waitFor()
  assert.equal(await p.locator('#rows').getByText('Disguised.pdf').count(), 0)
  await p.click('#upload [data-close]')
  for (const ext of formats) {
    const name = 'Bản mẫu.' + ext.toLowerCase()
    const bytes = fixture(ext)
    await p.click('#add')
    await p.setInputFiles('#file', {
      name,
      mimeType: 'application/octet-stream',
      buffer: bytes,
    })
    const title = 'Một cuốn sách · ' + ext
    assert.equal(await p.inputValue('#bookTitle'), 'Bản mẫu')
    await p.fill('#bookTitle', title)
    await p.check('#rights')
    await p.click('#publish')
    const row = p
      .locator('#rows tr')
      .filter({ has: p.getByRole('button', { name: title, exact: true }) })
    const [download] = await Promise.all([
      p.waitForEvent('download'),
      row.locator('.primary').click(),
    ])
    assert.equal(download.suggestedFilename(), name)
    assert.deepEqual(await readFile(await download.path()), bytes)
    assert(await p.isHidden('#details'))
    await row.locator('.title').click()
    assert.equal(await p.textContent('#bookName'), title)
    assert.equal(await p.textContent('#fileName'), 'File name · ' + name)
    assert.equal(await p.textContent('#save'), 'Download')
    assert.equal(await p.locator('#details a').count(), 0)
    assert.equal(p.context().pages().length, 1)
    await p.click('#details [data-close]')
    await p.waitForSelector('#details', { state: 'hidden' })
    console.log('PASS', name)
  }
  for (const [i, isbn] of ['0306406152', '9780306406157', '0-8044-2957-X'].entries()) {
    await p.click('#add')
    await p.setInputFiles('#file', {
      name: 'scan-' + i + '.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Synthetic story ' + i),
    })
    await p.fill('#bookTitle', 'The Orchard')
    await p.fill('#bookAuthor', 'A. Writer')
    await p.click('#editionFields summary')
    await p.fill('#bookIsbn', isbn)
    await p.check('#rights')
    await p.click('#publish')
    await p.waitForSelector('#upload', { state: 'hidden' })
  }
  await p.fill('#query', 'a. writer')
  const toggle = p.locator('#rows .work button[aria-expanded]')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await toggle.click()
  assert.equal(await p.locator('#rows td.edition').count(), 2)
  assert.equal(await p.locator('#rows td.variant').count(), 3)
  const second = p.locator('#rows tr[data-id]').filter({ hasText: 'scan-1.txt' })
  const [file] = await Promise.all([p.waitForEvent('download'), second.locator('.primary').click()])
  assert.equal(file.suggestedFilename(), 'scan-1.txt')
  assert.deepEqual(await readFile(await file.path()), Buffer.from('Synthetic story 1'))
  await p.fill('#query', '0-306-40615-2')
  assert.match(await p.locator('#rows .work').textContent(), /1 edition · 2 files/)
  console.log('PASS two editions, three downloads, original bytes and ISBN filtering')
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
