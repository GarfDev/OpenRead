// Five separate Chrome profiles on a private relay. D joins only after A exits.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { privateRelay } from '../fixtures/private-relay.mjs'

const relay = await privateRelay()
const downloads = []
const name = 'replica-orchard.txt'
const bytes = Buffer.from(
  Array.from({ length: 32000 }, (_, i) => 'Synthetic orchard line ' + i + '\n').join(''),
)
const hash = (data) => createHash('sha256').update(data).digest('hex')
const id = hash(bytes)
const row = '#rows tr[data-id="' + id + '"]'
const replicas = '#hosts #replicaList [data-state]'
const control = Buffer.from('This second synthetic book has no replica approval.')
const unapproved = '#rows tr[data-id="' + hash(control) + '"]'

async function open(label) {
  const page = await relay.open(label)
  page.setDefaultTimeout(45000)
  page.on('download', () => downloads.push(label))
  await page.goto(new URL('../../OpenRead.html', import.meta.url).href)
  await page.waitForSelector('html[data-ready=true]')
  return page
}

async function seeds(page, count) {
  await page
    .locator(row + ' .seed')
    .filter({ hasText: new RegExp('^' + count + '$') })
    .waitFor()
}

async function publish(page, name, buffer) {
  await page.click('#add')
  await page.setInputFiles('#file', { name, mimeType: 'text/plain', buffer })
  await page.check('#rights')
  await page.click('#publish')
  await page.waitForSelector('#upload', { state: 'hidden' })
}

async function approve(page, state = 'ready') {
  await page.click('#manageHosts')
  assert.equal(await page.locator(replicas).count(), 0)
  await page.click('#hosts [data-close]')
  await page.click(row + ' button.title')
  assert.equal(await page.isChecked('#replicaRights'), false)
  assert(await page.isDisabled('#replicaApprove'))
  await page.check('#replicaRights')
  await page.click('#replicaApprove')
  await page.waitForSelector('#details', { state: 'hidden' })
  await page.click('#manageHosts')
  await page.waitForSelector('#hosts #replicaList [data-state="' + state + '"]')
  assert.equal(await page.locator(replicas).count(), 1)
  assert((await page.textContent(replicas)).includes(name))
  assert(
    (await page.textContent('#replicaUsage')).includes(
      (bytes.length / 1024).toFixed(1) + ' KiB / 64 MiB',
    ),
  )
  // Check while the replica is live, before a reload or opt-out can clear storage.
  const stored = await page.evaluate(async () => {
    const values = [globalThis.localStorage, globalThis.sessionStorage]
    const read = (request) =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    for (const { name } of await globalThis.indexedDB.databases()) {
      const db = await read(globalThis.indexedDB.open(name))
      for (const store of db.objectStoreNames)
        values.push(await read(db.transaction(store).objectStore(store).getAll()))
      db.close()
    }
    return JSON.stringify(values)
  })
  assert(!stored.includes(id) && !stored.includes(name), 'Replica metadata persisted')
  await page.click('#hosts [data-close]')
  await page.click(unapproved + ' button.title')
  assert.equal(await page.isChecked('#replicaRights'), false, 'Approval leaked to another book')
  await page.click('#details [data-close]')
}

async function reloadEmpty(page) {
  await page.reload()
  await page.waitForSelector('html[data-ready=true]')
  await page.click('#manageHosts')
  assert.equal(await page.locator(replicas).count(), 0)
  assert.equal(await page.locator(row).count(), 0, 'Replica restored as a local book')
}

try {
  const [a, b] = await Promise.all([open('a'), open('b')])
  await a.locator('#network').filter({ hasText: '1 peer' }).waitFor()
  const c = await open('c')
  await a.locator('#network').filter({ hasText: '2 peers' }).waitFor()
  await publish(a, 'control.txt', control)
  await publish(a, name, bytes)
  await Promise.all([seeds(b, 1), seeds(c, 1)])
  await approve(b)
  await seeds(c, 2)
  await approve(c)
  await seeds(a, 3)
  assert.equal(await a.textContent(unapproved + ' .seed'), '1')
  assert.deepEqual(downloads, [])
  console.log('PASS one original and two approved, ready replicas without automatic downloads')

  const standby = await open('standby')
  await seeds(standby, 3)
  await approve(standby, 'standby')
  await a.close()
  await standby.click('#manageHosts')
  await standby.waitForSelector('#replicaList [data-state="ready"]')
  const d = await open('d')
  await seeds(d, 3)
  console.log('PASS approved standby repaired from surviving sources after original left')
  await standby.click('#clearReplicas')
  await seeds(d, 2)
  assert.equal(await d.locator(unapproved).count(), 0)
  await d.click(row + ' .primary')
  assert.equal(await d.isChecked('#reseed'), false)
  const [file] = await Promise.all([d.waitForEvent('download'), d.click('#download')])
  assert.equal(file.suggestedFilename(), name)
  assert.equal(hash(await readFile(await file.path())), id)
  console.log('PASS late reader verified SHA-256 after the original seed left', id)

  await b.click('#manageHosts')
  await b.click('#clearReplicas')
  await b.waitForSelector(replicas, { state: 'detached' })
  assert.match(await b.textContent('#replicaUsage'), /0 B \/ 64 MiB$/)
  await seeds(d, 1)
  // C still has a ready replica at reload. B has explicitly withdrawn its copy.
  await reloadEmpty(c)
  await seeds(d, 0)
  await reloadEmpty(b)
  assert.deepEqual(downloads, ['d'])
  assert.deepEqual(relay.errors, [])
  console.log('PASS withdrawal, no replica restored on reload, only D downloaded')
} finally {
  await relay.close()
}
