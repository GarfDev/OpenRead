/* global document, innerWidth, getComputedStyle */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { readFile } from 'node:fs/promises'
const url = new URL('../../OpenRead.html', import.meta.url)
const html = await readFile(url)
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const p = await browser.newPage()
  const errors = []
  p.on('pageerror', (e) => {
    console.log(e.message)
    errors.push(e.message)
  })
  await p.context().setOffline(true)
  await p.goto(url.href)
  await p.waitForSelector('html[data-ready=true]', { timeout: 5000 })
  assert.equal(await p.inputValue('#language'), 'en')
  await p.emulateMedia({ colorScheme: 'light' })
  await p.hover('#network')
  await p.waitForSelector('#relayPanel:visible')
  assert.equal(await p.textContent('#relayEmpty'), 'No relays connected')
  for (const colorScheme of ['light', 'dark']) {
    await p.emulateMedia({ colorScheme })
    await p.waitForSelector('html[data-theme=' + colorScheme + ']', { state: 'attached' })
    const background = (id) =>
      p
        .locator(id)
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor)
    assert.equal(await background('#relayPanel'), await background('dialog'))
    assert.equal(await background('#relayHeading'), await background('th'))
  }
  await p.keyboard.press('Escape')
  assert(await p.isHidden('#relayPanel'))
  await p.click('#manageHosts')
  assert(await p.isChecked('#volunteer'))
  await p.uncheck('#volunteer')
  await p.click('#saveHosts')
  await p.reload()
  await p.waitForSelector('html[data-ready=true]')
  await p.click('#manageHosts')
  assert(!(await p.isChecked('#volunteer')))
  await p.click('#hosts [data-close]')
  await p.emulateMedia({ colorScheme: 'dark' })
  await p.waitForSelector('html[data-theme=dark]', { state: 'attached' })
  await p.selectOption('#theme', 'light')
  await p.selectOption('#language', 'vi')
  await p.reload()
  await p.waitForSelector('html[data-ready=true]')
  assert.equal(await p.getAttribute('html', 'lang'), 'vi')
  assert.equal(await p.getAttribute('html', 'data-theme'), 'light')
  assert.equal(await p.textContent('#network'), 'Ngoại tuyến')
  await p.setViewportSize({ width: 320, height: 568 })
  for (const lang of ['vi', 'en']) {
    await p.selectOption('#language', lang)
    await p.selectOption('#theme', lang === 'vi' ? 'dark' : 'light')
    await p.click('#showDisclaimer')
    assert.equal(await p.locator('#disclaimer').evaluate((d) => d.scrollTop), 0)
    assert.equal(
      await p.textContent('#disclaimerTitle'),
      lang === 'vi' ? 'Trách nhiệm của bạn' : 'Your responsibilities',
    )
    assert.equal(await p.locator('#disclaimer h3').count(), 5)
    assert.match(await p.textContent('#disclaimer'), lang === 'vi' ? /mã độc/ : /malware/)
    assert(await p.locator('#disclaimer').evaluate((d) => d.scrollWidth <= d.clientWidth))
    await p.click('#disclaimer [data-close]')
    assert.equal(await p.isVisible('#disclaimer'), false)
    const vi = lang === 'vi'
    assert.match(
      await p.locator('label:has(#status)').textContent(),
      vi ? /Trạng thái seed/ : /Seed status/,
    )
    await p.click('#manageHosts')
    assert.match(await p.textContent('#hosts'), vi ? /Hỗ trợ peer/ : /Help peers/)
    assert(await p.locator('#hosts').evaluate((d) => d.scrollWidth <= d.clientWidth))
    await p.click('#hosts [data-close]')
    await p.click('#add')
    assert(await p.isHidden('#picked'))
    await p.click('#example')
    await p.waitForSelector('#picked:visible')
    assert.match(await p.textContent('#picked'), vi ? /Ba truyện ngắn/ : /Three Short Stories/)
    await p.setInputFiles('#file', {
      name: 'local.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('test'),
    })
    assert(await p.isHidden('#picked'))
    await p.click('#upload [data-close]')
  }
  console.log('PASS offline responsibility notice in English and Vietnamese at 320px')
  await p.selectOption('#language', 'en')
  await p.emulateMedia({ colorScheme: 'light' })
  await p.reload()
  await p.waitForSelector('html[data-ready=true]')
  assert.equal(await p.textContent('#network'), 'Offline')
  assert.equal(await p.locator('#connect').count(), 0)
  assert.equal(await p.inputValue('#language'), 'en')
  for (const width of [1024, 390, 320]) {
    await p.setViewportSize({ width, height: 940 })
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    if (width !== 320)
      await p.screenshot({ path: width === 1024 ? 'start.png' : 'mobile.png', fullPage: true })
  }
  await p.click('#guide')
  assert(await p.isVisible('#gettingStarted'))
  await p.click('#gettingStarted [data-close]')
  await p.click('#add')
  await p.setInputFiles('#file', {
    name: 'Private.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('private fixture'),
  })
  await p.check('#rights')
  await p.click('#publish')
  await p.waitForSelector('#upload', { state: 'hidden' })
  await p.click('#filterToggle')
  await p.selectOption('#release', 'unknown')
  await p.selectOption('#genre', 'unknown')
  assert.equal(await p.locator('tbody tr').count(), 1)
  await p.selectOption('#status', 'mine')
  assert.match(await p.textContent('#rows'), /Private/)
  await p.click('#reset')
  await p.selectOption('#release', 'range')
  await p.fill('#from', '2026-12-19')
  await p.fill('#until', '2026-12-18')
  assert.match(await p.textContent('#empty'), /Start date/)
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await p.click('#reset')
  await p.fill('#query', 'Private')
  assert.equal(await p.locator('#rows tr').count(), 1)
  await p.click('#invite')
  assert(await p.isHidden('#webInvite'))
  const [download] = await Promise.all([p.waitForEvent('download'), p.click('#appFile')])
  assert.equal(download.suggestedFilename(), 'OpenRead.html')
  assert(
    (await readFile(await download.path())).equals(html),
    'Shared copy must be byte-identical to the app',
  )
  // Replacing a bundled story with identical bytes must not bypass Stop seeding.
  const reload = async () => {
    await p.reload()
    await p.waitForSelector('html[data-ready=true]')
  }
  await reload()
  await p.click('#searchButton')
  assert.equal(await p.textContent('#searchButton'), 'Read')
  const [sample] = await Promise.all([
    p.waitForEvent('download'),
    p.locator('#rows tr[data-id] .primary').first().click(),
  ])
  await p.click('#add')
  await p.setInputFiles('#file', {
    name: 'Personal.txt',
    mimeType: 'text/plain',
    buffer: await readFile(await sample.path()),
  })
  await p.check('#remember')
  await p.check('#rights')
  await p.click('#publish')
  await p.waitForSelector('#upload', { state: 'hidden' })
  assert.equal(await p.inputValue('#query'), '')
  assert.equal(await p.textContent('#searchButton'), 'Try sample')
  const title = p.locator('#rows .title').filter({ hasText: 'Personal' })
  for (const reopen of [false, true]) {
    if (reopen) {
      await p.click('#toggle')
      await p.waitForSelector('#details', { state: 'hidden' })
      await reload()
    }
    await title.click()
    assert.equal(await p.textContent('#toggle'), 'Stop seeding')
    await p.click('#toggle')
    await p.waitForSelector('#details', { state: 'hidden' })
    await reload()
    await title.click()
    assert.match(await p.textContent('#toggle'), /I have permission/)
    assert(await p.isVisible('#remove'))
    assert(await p.isHidden('#story'))
    assert.equal(await p.textContent('#story'), '')
    assert(await p.isVisible('#copyNotice'))
  }
  // Simulate closing the page before the IndexedDB write can even start.
  await p.click('#toggle')
  await p.waitForSelector('#details', { state: 'hidden' })
  await reload()
  await title.click()
  assert.equal(await p.textContent('#toggle'), 'Stop seeding')
  await p.evaluate(() => {
    globalThis.indexedDB.open = () => ({})
    document.querySelector('#toggle').click()
    document.querySelector('#toggle').click() // Repeating Stop must never grant permission.
  })
  await reload()
  await title.click()
  assert.match(await p.textContent('#toggle'), /I have permission/)
  console.log('PASS interrupted withdrawal prevents automatic sharing')
  // Approving a renamed copy must not reactivate an older filename if neither
  // the withdrawal nor the replacement makes it to disk before the reload.
  await p.click('#toggle')
  await p.waitForSelector('#details', { state: 'hidden' })
  await title.click()
  await p.evaluate(() => {
    globalThis.pendingWrites = 0
    globalThis.indexedDB.open = () => {
      globalThis.pendingWrites++
      return {}
    }
  })
  await p.click('#toggle')
  await p.keyboard.press('Escape')
  await p.click('#add')
  await p.setInputFiles('#file', {
    name: 'Renamed.txt',
    mimeType: 'text/plain',
    buffer: await readFile(await sample.path()),
  })
  await p.check('#remember')
  await p.check('#rights')
  await p.click('#publish')
  await p.waitForFunction(() => globalThis.pendingWrites === 2)
  await reload()
  await title.click()
  assert.match(await p.textContent('#toggle'), /I have permission/)
  console.log('PASS new permission cannot revive an old filename')
  // Simulate an ambiguous pre-upgrade record and switch language before reopening.
  await p.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const open = globalThis.indexedDB.open('openread-p2p-v3')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    await new Promise((resolve, reject) => {
      const tx = db.transaction('books', 'readwrite')
      const store = tx.objectStore('books')
      const request = store.getAll()
      request.onsuccess = () => {
        const row = request.result.find((book) => book.name === 'Personal.txt')
        delete row.sharingVersion
        store.put({ ...row, sharing: true })
      }
      tx.oncomplete = resolve
      tx.onabort = () => reject(tx.error)
    })
    db.close()
  })
  await p.keyboard.press('Escape')
  await p.selectOption('#language', 'vi')
  await reload()
  await title.click()
  assert.match(await p.textContent('#toggle'), /Tôi có quyền/)
  console.log('PASS personal copy of a sample stays withdrawn after reload')
  await p.route('https://example.invalid/**', (r) =>
    r.fulfill({ body: html, contentType: 'text/html;charset=utf-8' }),
  )
  await p.goto('https://example.invalid/read/?private=1#token')
  await p.click('#invite')
  assert.equal(await p.inputValue('#address'), 'https://example.invalid/read/')
  assert(await p.isHidden('#fileInvite'))
  assert.deepEqual(errors, [])
  console.log('PASS newcomer guide, layout, private-data isolation and HTTPS invitation')
} finally {
  await browser.close()
}
