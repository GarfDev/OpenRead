/* global window, document */
// Synthetic in-tab cost only. No WebRTC, file I/O or network round trips.
import { chromium } from 'playwright-core'
import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
const {
  outputFiles: [{ text }],
} = await build({
  stdin: {
    contents:
      "import {Catalog} from './apps/web/catalog.js';import {createCatalogView} from './apps/web/catalog-view.js';window.makeCatalog=()=>new Catalog();window.view=createCatalogView;",
    resolveDir: process.cwd(),
  },
  write: false,
  bundle: true,
  minify: true,
})
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
})
try {
  console.log('Chrome', browser.version(), 'local input to layout (ms)')
  for (const n of [500, 10000, 100000]) {
    const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 850 } })
    await page.setContent(await readFile('apps/web/index.html', 'utf8'))
    await page.addScriptTag({ content: text })
    console.log(
      await page.evaluate(async (n) => {
        const lib = window.makeCatalog()
        const books = new Map()
        const hash = (i) => (i + 1).toString(16).padStart(8, '0').repeat(8)
        const parts = Array.from({ length: 40 }, (_, i) => hash(i))
        for (let i = 0; i < n; i++) {
          const id = hash(i)
          const name =
            'Book ' + String((i * 15485863) % n).padStart(7, '0') + ' - Selected essays.pdf'
          books.set(id, {
            id,
            name,
            size: 10 * 1024 * 1024,
            parts: parts.slice(),
            genre: '',
            published: '',
          })
        }
        lib.updateSource('host:test', { origin: 'https://test.invalid', books })
        const render = window.view(lib, {
          session: () => ({ connected: true }),
          replicas: { books: () => [], entries: new Map() },
          details() {},
          saveFile() {},
          ask() {},
        })
        const query = document.getElementById('query')
        const start = performance.now()
        render()
        void document.body.offsetHeight
        const initial = performance.now() - start
        const times = []
        for (let i = 0; i < 28; i++) {
          await new Promise((resolve) => setTimeout(resolve, 0))
          const before = performance.now()
          query.value = i % 2 ? 'book 0000000' : 'book'
          // Include any typing delay and the completed render in the measurement.
          const updated = new Promise((resolve) => {
            const observer = new globalThis.MutationObserver(() => {
              observer.disconnect()
              resolve()
            })
            observer.observe(document.getElementById('rows'), { childList: true })
          })
          query.dispatchEvent(new Event('input'))
          await updated
          void document.body.offsetHeight
          const elapsed = performance.now() - before
          if (i >= 3) times.push(elapsed)
        }
        times.sort((a, b) => a - b)
        return {
          n,
          initial: initial.toFixed(1),
          p50: times[12].toFixed(1),
          p95: times[23].toFixed(1),
        }
      }, n),
    )
    await page.close()
  }
} finally {
  await browser.close()
}
