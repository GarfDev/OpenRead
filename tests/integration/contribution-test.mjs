// Offline tabs in one storage area. A space edit cannot override a newer traffic limit.
import assert from 'node:assert/strict'
import { launchChrome } from '../fixtures/private-relay.mjs'

const browser = await launchChrome()
try {
  const context = await browser.newContext({ offline: true })
  const errors = []
  async function tab() {
    const page = await context.newPage()
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('websocket', () => errors.push('Unexpected socket'))
    await page.goto(new URL('../../OpenRead.html', import.meta.url).href)
    await page.waitForSelector('html[data-ready=true]')
    return page
  }
  async function open(p) {
    await p.click('#manageHosts')
    if (!(await p.isVisible('#contributionDaily'))) await p.click('#contributionPanel summary')
    await p.waitForSelector('#contributionEnabled:enabled')
  }
  const a = await tab(),
    b = await tab()
  for (const daily of ['8', '1']) {
    await open(a)
    await open(b)
    assert.equal(await b.isChecked('#contributionEnabled'), daily === '1')
    await b.fill('#contributionSpace', '2')
    await a.check('#contributionEnabled')
    await a.fill('#contributionDaily', daily)
    await a.click('#saveHosts')
    await a.waitForSelector('#hosts', { state: 'hidden' })
    await b.click('#saveHosts')
    await b.locator('#contributionError').filter({ hasText: 'another tab' }).waitFor()
    assert.equal(await b.inputValue('#contributionSpace'), '2')
    await b.click('#hosts [data-close]')
    await open(b)
    assert(await b.isChecked('#contributionEnabled'))
    assert.equal(await b.inputValue('#contributionDaily'), daily)
    assert.equal(await b.inputValue('#contributionSpace'), '64')
    await b.click('#hosts [data-close]')
  }
  assert.deepEqual(errors, [])
  console.log('PASS stale edits preserved the newer opt-in and daily limit in another tab')
} finally {
  await browser.close()
}
