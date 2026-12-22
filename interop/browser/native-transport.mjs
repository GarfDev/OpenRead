// Serial bridge, one approved loopback rendezvous. No product or SDK imports.
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'
import { connect, refused } from './native.mjs'
let browser
try {
  browser = await chromium.launch({
    channel: 'chrome',
    args: [
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--allow-loopback-in-peer-connection',
      '--use-fake-device-for-media-stream',
    ],
  })
  const page = await browser.newPage({ serviceWorkers: 'block' })
  await page.context().grantPermissions(['microphone'])
  await page.route('**/*', (route) => route.abort())
  await page.route('http://127.0.0.1/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  )
  await page.goto('http://127.0.0.1/')
  console.error('Chrome', browser.version())
  const { upp, textSearch, request } = await connect(page, process.argv[2])
  console.log(JSON.stringify({ upp, textSearch }))
  for await (const line of createInterface({ input: process.stdin })) {
    const { op, params } = JSON.parse(line)
    const result = await request(op, params)
    if (result === refused) console.log('null')
    else console.log(JSON.stringify(op === 'piece' ? result.toString('base64') : result))
  }
} finally {
  await browser?.close()
}
