// Use a real host under a deliberately small descriptor budget. All bytes are generated here.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { chromium, webkit } from 'playwright-core'
import { MAX_FILE_BYTES, CHUNK } from './swarm.js'

const dir = await mkdtemp(join(tmpdir(), 'openread-large-'))
const filename = 'Synthetic scan.pdf'
const path = join(dir, filename)
const binary = process.env.OPENREAD_HOST || './host/target/release/openread-host'
let child
async function digest(path) {
  const hash = createHash('sha256')
  for await (const data of createReadStream(path)) hash.update(data)
  return hash.digest('hex')
}

async function browserCheck(engine, origin, id) {
  const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {})
  try {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(120000)
    await page.routeWebSocket('**/*', (socket) => socket.close())
    await page.goto(origin)
    const more = page.locator('#moreHosts button')
    await more.waitFor()
    assert.equal(await page.locator('#rows tr').count(), 100)
    await page.click('#nextPage')
    assert.equal(await page.textContent('#pageNumber'), '2 / 6')
    await page.click('#prevPage')
    await page.fill('#query', 'Synthetic scan')
    await more.click()
    await more.click()
    await page.waitForSelector('#moreHosts', { state: 'hidden' })
    const row = page.locator('tr[data-id="' + id + '"]')
    await row.locator('.primary').click()
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download')])
    assert.equal(await digest(await download.path()), id)
    await page.locator('#jobStatus').filter({ hasText: 'SHA-256 verified' }).waitFor()
    assert.deepEqual(errors, [])
    console.log(engine.name(), 'PASS 250 MiB, correct SHA-256, no browser errors')
  } finally {
    await browser.close()
  }
}

try {
  for (let i = 0; i < 1000; i++)
    await writeFile(join(dir, 'book-' + i + '.txt'), 'Book number ' + i)
  const pdf = await open(path, 'w')
  try {
    await pdf.write(Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n'))
    const end = Buffer.from('\n%%EOF')
    await pdf.write(end, 0, end.length, MAX_FILE_BYTES - end.length)
  } finally {
    await pdf.close()
  }
  const id = await digest(path)
  const tooLarge = await open(join(dir, 'oversize.pdf'), 'w')
  await tooLarge.truncate(MAX_FILE_BYTES + 1)
  await tooLarge.close()
  child = spawn(
    '/bin/sh',
    [
      '-c',
      'ulimit -n 64 && exec "$@"',
      'host',
      binary,
      '--share',
      dir,
      '--listen',
      '127.0.0.1:0',
      '--scan-seconds',
      '10',
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  let origin
  for await (const line of createInterface({ input: child.stdout })) {
    if (line.startsWith('Listening on ')) {
      origin = new URL(line.slice(13)).origin
      break
    }
  }
  assert(origin)
  const base = origin + '/openread/v1'
  let count = 0
  const ids = new Set()
  for (let page = 0; page < 21; page++) {
    const data = await (await fetch(base + '/catalog/' + page)).json()
    assert.equal(data.page, page)
    assert.equal(data.pages, 21)
    for (const book of data.books) {
      ids.add(book.id)
      if (book.id === id) assert.equal(book.parts.length, MAX_FILE_BYTES / CHUNK)
    }
    count += data.books.length
  }
  assert.equal(count, 1001)
  assert.equal(ids.size, count)
  assert(ids.has(id))
  assert.equal((await fetch(base + '/catalog/21')).status, 404)
  console.log('PASS 1,001 books under 64 file descriptors across 21 pages')
  await browserCheck(chromium, origin, id)
  if (process.env.OPENREAD_WEBKIT) await browserCheck(webkit, origin, id)
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, 'exit')
    child.kill('SIGTERM')
    await exit
  }
  await rm(dir, { recursive: true, force: true })
}
