// Local files only. No relay, RTC session, downloads or stored user data.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'

const reader = new URL('../../OpenRead.html#invite', import.meta.url)
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--disable-background-networking'],
})
const errors = []
async function offlinePage(width, height) {
  const page = await browser.newPage({
    offline: true,
    locale: 'en-US',
    viewport: { width, height },
    hasTouch: width <= 1024,
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(5000)
  page.on('pageerror', (error) => errors.push(error.message))
  return page
}

async function accessibility(page, lang, theme, width) {
  await page.selectOption('#language', lang)
  await page.selectOption('#theme', theme)
  await page.focus('#manageHosts')
  await page.keyboard.press('Enter')
  const vi = lang === 'vi'
  const dialog = page.getByRole('dialog', { name: vi ? 'Host chia sẻ sách' : 'Book hosts' })
  await dialog.waitFor()
  const toggle = dialog.locator('#indexSettings summary')
  await toggle.focus()
  await page.keyboard.press('Space')
  const help = vi
    ? 'Cần bật tìm peer và Hỗ trợ peer tìm sách. Không sao chép tệp.'
    : 'Requires discovery and Help peers search. No file copies.'
  const notice = vi
    ? 'Khi thu hồi, relay thấy một mã có chữ ký. Thông tin hết hạn sau 60 giây.'
    : 'On withdrawal, relays see a signed code. Listings expire in 60 seconds.'
  const labels = vi
    ? [
        'Cho peer lưu tạm thông tin sách tôi chia sẻ',
        'Lưu tạm thông tin có chữ ký trong RAM',
        'Trả lời tìm kiếm từ chỉ mục này',
      ]
    : [
        'Let peers cache my shared listings',
        'Cache signed listings in memory',
        'Answer searches from this index',
      ]
  const boxes = dialog.locator('#indexSettings').getByRole('checkbox')
  assert.equal(await boxes.count(), 3)
  for (let i = 0; i < labels.length; i++) {
    const box = boxes.nth(i)
    assert((await box.isDisabled()) && !(await box.isChecked()))
    assert.equal(
      await box.getAttribute('aria-describedby'),
      i === 0 ? 'indexHelp indexNotice' : 'indexHelp',
    )
    assert.equal(await dialog.getByRole('checkbox', { name: labels[i], exact: true }).count(), 1)
  }
  assert.equal(await toggle.getAttribute('aria-describedby'), 'indexHelp')
  assert.equal(await dialog.locator('#indexHelp').innerText(), help)
  assert.equal(await dialog.locator('#indexNotice').innerText(), notice)
  const layout = await dialog.evaluate((el) => {
    const minHeight = Math.min(
      ...Array.from(
        el.querySelectorAll('#indexSettings :is(summary,label)'),
        (item) => item.getBoundingClientRect().height,
      ),
    )
    const root = el.ownerDocument.documentElement
    return {
      minHeight,
      overflow: Math.max(root.scrollWidth - root.clientWidth, el.scrollWidth - el.clientWidth),
    }
  })
  assert.equal(layout.overflow, 0)
  if (width <= 1024) assert(layout.minHeight >= 44)
  if (
    process.env.UI_SHOTS &&
    width === 320 &&
    ((vi && theme === 'light') || (!vi && theme === 'dark'))
  ) {
    await dialog.locator('#indexSettings').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.screenshot({ path: join(process.env.UI_SHOTS, lang + '-320.png') })
  }
  await page.keyboard.press('Enter')
  assert.equal(await dialog.locator('#indexSettings[open]').count(), 0)
  await page.keyboard.press('Escape')
  await page.locator('#manageHosts:focus').waitFor()
  console.log(width, lang, theme, layout)
}

async function sameQuery(page) {
  const counts = await page.evaluate(async () => {
    const { document } = globalThis
    const query = document.getElementById('query')
    const stats = { totals: 0, searches: 0 }
    new globalThis.MutationObserver((list) => (stats.totals += list.length)).observe(
      document.getElementById('total'),
      { childList: true },
    )
    new globalThis.MutationObserver((list) => {
      for (const change of list) if (change.addedNodes[0]?.data) stats.searches++
    }).observe(document.getElementById('searchScope'), { childList: true })
    query.value = 'Đảo'
    query.dispatchEvent(new globalThis.CompositionEvent('compositionend'))
    query.dispatchEvent(new globalThis.InputEvent('input'))
    query.form.requestSubmit()
    await new Promise((resolve) => globalThis.requestAnimationFrame(resolve))
    query.form.requestSubmit()
    query.value = ' ĐẢO '
    query.dispatchEvent(new globalThis.InputEvent('input'))
    const language = document.getElementById('language')
    language.value = language.value === 'vi' ? 'en' : 'vi'
    language.dispatchEvent(new Event('change'))
    await new Promise((resolve) => globalThis.requestAnimationFrame(resolve))
    return stats
  })
  // One scan for the term and one for localized rows. No new search on translation.
  assert.deepEqual(counts, { totals: 2, searches: 1 })
  console.log('standalone', counts)
}

// Count actual catalog scans in the view without exposing test hooks in the app.
async function catalog() {
  const page = await offlinePage(1280, 800)
  await page.goto(new URL('../../apps/web/index.html', import.meta.url).href)
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
    import {Catalog} from './apps/web/catalog.js'
    import {createCatalogView} from './apps/web/catalog-view.js'
    const library=new Catalog()
    const add=(n,name)=>{
      const id=n.toString(16).padStart(64,'0')
      library.books.set(id,{id,name,size:123})
    }
    for(let n=1;n<=501;n++) add(n,n===1?'Đảo xanh.txt':'Story '+n+'.txt')
    const rows=library.rows.bind(library)
    window.scans=[]
    library.rows=(filters,session)=>{
      window.scans.push(filters.query)
      return rows(filters,session)
    }
    const render=createCatalogView(library,{session:()=>({connected:false}),replicas:{books:()=>[],entries:new Map()}})
    render()
    window.addResult=()=>{add(502,'Đảo vàng.txt');render()}
  `,
    },
    write: false,
    bundle: true,
  })
  await page.addScriptTag({ content: outputFiles[0].text })
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'))
  const input = page.locator('#query')
  const scans = () => page.evaluate(() => globalThis.scans)
  await input.fill('dao')
  await input.press('Enter')
  await page.locator('#rows .title:focus').waitFor()
  assert.equal(await page.locator('#rows .title').count(), 1)
  await input.fill(' DAO ')
  await input.press('Enter')
  await page.clock.runFor(120)
  assert.deepEqual(await scans(), ['', 'dao'])
  await page.evaluate(() => globalThis.addResult())
  assert.equal(await page.locator('#rows .title').count(), 2)
  await input.fill('dao xanh')
  await input.fill('dao')
  await page.clock.runFor(120)
  assert.deepEqual(await scans(), ['', 'dao', 'dao'])
  await input.fill('dao vang')
  await page.clock.runFor(100)
  assert.equal(await page.locator('#rows .title').count(), 1)
  await page.locator('#clearQuery').press('Enter')
  assert.deepEqual(await scans(), ['', 'dao', 'dao', 'dao vang', ''])
  assert.equal(await input.inputValue(), '')
  console.log('502 listings', await scans())
  await page.close()
}

try {
  console.log(browser.version())
  for (const [width, height] of [
    [320, 640],
    [390, 844],
    [768, 1024],
    [1024, 768],
    [1280, 800],
  ]) {
    const page = await offlinePage(width, height)
    await page.goto(reader.href)
    await page.locator('#hosts[open]').waitFor()
    await page.keyboard.press('Escape')
    for (const lang of ['vi', 'en'])
      for (const theme of ['light', 'dark']) await accessibility(page, lang, theme, width)
    if (width === 320) {
      await sameQuery(page)
      const copy = await page.locator('#appFile').evaluate(async (el) => {
        if (!el.href.startsWith('blob:')) throw Error('Expected a local Blob')
        return (await fetch(el.href)).text()
      })
      assert(copy === (await readFile(reader, 'utf8')), 'Standalone export differs')
      console.log('standalone export matches', Buffer.byteLength(copy))
    }
    await page.close()
  }
  await catalog()
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
