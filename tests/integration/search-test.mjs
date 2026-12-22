// Two clean profiles, a signed loopback relay and synthetic titles.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { privateRelay } from '../fixtures/private-relay.mjs'

const relay = await privateRelay()
const url = new URL('../../OpenRead.html', import.meta.url).href
try {
  const reader = await relay.page(chromium, 'reader', {
    hasTouch: true,
    viewport: { width: 320, height: 680 },
  })
  await reader.goto(url)
  await reader.waitForSelector('html[data-ready=true]')
  const titles = reader.locator('#rows .title')
  assert.equal(await titles.count(), 0)
  assert.equal(await reader.inputValue('#release'), 'any')
  const source = await relay.open('source')
  await source.goto(url)
  await source.waitForSelector('html[data-ready=true]')
  async function add(title, date, ext = 'txt') {
    await source.click('#add')
    await source.setInputFiles('#file', {
      name: title + '.' + ext,
      mimeType: 'text/plain',
      buffer: Buffer.from((title + '\n').repeat(140)),
    })
    await source.fill('#bookAuthor', 'Nguyễn Minh Anh')
    await source.selectOption('#bookGenre', 'Văn học')
    if (date) await source.fill('#published', date)
    await source.check('#rights')
    await source.click('#publish')
    await source.waitForSelector('#upload', { state: 'hidden' })
    await titles.filter({ hasText: title }).waitFor()
  }
  await add('Đảo mùa hè', '2016-05-02')
  await add('Đảo mây', '2024-06-09')
  await add('Sóng xa', '', 'md')
  assert.deepEqual(await titles.allTextContents(), ['Đảo mây', 'Đảo mùa hè', 'Sóng xa'])
  await reader.selectOption('#language', 'vi')
  await reader.fill('#query', 'Đảo Nguyễn'.normalize('NFD'))
  assert.equal(await titles.count(), 2)
  await reader.fill('#query', 'dao nguyen')
  await reader.press('#query', 'Enter')
  assert(await titles.first().evaluate((el) => el.matches(':focus')))
  await reader.click('#filterToggle')
  await reader.selectOption('#genre', 'Văn học')
  await reader.selectOption('#type', 'TXT')
  await reader.selectOption('#status', 'rare')
  await reader.selectOption('#release', 'range')
  await reader.fill('#from', '2016-05-02')
  await reader.fill('#until', '2024-06-09')
  await reader.selectOption('#sortField', 'name')
  await reader.click('#sortDirection')
  await reader.click('#filterToggle')
  assert.match(await reader.innerText('#activeFilters'), /Văn học.*2016-05-02.*2024-06-09.*TXT/)
  await add('Đảo bình minh', '2020-04-15')
  assert.deepEqual(await titles.allTextContents(), ['Đảo mùa hè', 'Đảo mây', 'Đảo bình minh'])
  assert.equal(await reader.inputValue('#sortField'), 'name')
  assert.equal(await reader.textContent('#sortDirection'), '↓')
  await reader.evaluate(() => globalThis.scrollTo(0, 0))
  for (const [width, height] of [
    [320, 680],
    [390, 844],
    [768, 1024],
    [1280, 800],
  ]) {
    await reader.setViewportSize({ width, height })
    for (const lang of ['vi', 'en']) {
      await reader.selectOption('#language', lang)
      assert.equal(await reader.inputValue('#query'), 'dao nguyen')
      assert.equal(await reader.inputValue('#type'), 'TXT')
      assert.equal(await reader.inputValue('#sortField'), 'name')
      assert.equal(await titles.count(), 3)
      assert(
        await reader.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
        ),
      )
      if (process.env.OPENREAD_SHOTS)
        await reader.screenshot({
          path: process.env.OPENREAD_SHOTS + '/' + lang + '-' + width + '.png',
          fullPage: true,
        })
    }
  }
  await reader.click('#clearQuery')
  assert.equal(await reader.inputValue('#query'), '')
  assert.equal(await titles.count(), 3)
  await reader.selectOption('#release', 'unknown')
  assert.equal(await titles.count(), 0)
  assert.match(await reader.textContent('#emptyMessage'), /filters/)
  await reader.selectOption('#type', 'MD')
  assert.deepEqual(await titles.allTextContents(), ['Sóng xa'])
  await reader.click('#reset')
  assert.equal(await reader.inputValue('#release'), 'any')
  assert.equal(await reader.inputValue('#sortField'), 'published')
  assert.deepEqual(await titles.allTextContents(), [
    'Đảo mây',
    'Đảo bình minh',
    'Đảo mùa hè',
    'Sóng xa',
  ])
  await reader.click('[data-sort="size"]')
  assert.equal(await reader.inputValue('#sortField'), 'size')
  assert.deepEqual(relay.errors, [])
  console.log('PASS fresh, Vietnamese, filters, sort on source refresh, clear, reset, 8 layouts')
} finally {
  await relay.close()
}
