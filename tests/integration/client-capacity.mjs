// One Chrome page, independent RTC clients, one real Rust host. The client
// count is a test workload, not a limit on the number of live sessions.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { runRtcTest } from './discovery-rotation.mjs'

const count = Number(process.env.RTC_CLIENTS || 20)
assert(Number.isSafeInteger(count) && count > 16)
const bytes = Buffer.from('Synthetic capacity test.\n'.repeat(15000))
const id = createHash('sha256').update(bytes).digest('hex')
await runRtcTest(async ({ page, start, readers, presence, root }) => {
  const { outputFiles } = await build({
    entryPoints: ['apps/web/rtc-hosts.js'],
    globalName: 'openread',
    bundle: true,
    write: false,
  })
  const path = join(root, 'clients.html')
  await writeFile(path, '<!doctype html><title>OpenRead RTC clients</title>')
  await page.goto(pathToFileURL(path).href)
  await page.addScriptTag({ content: outputFiles[0].text })
  await start(1, bytes)
  await page.evaluate((count) => {
    globalThis.clients = Array.from({ length: count }, () => {
      const client = { lost: 0 }
      client.rtc = globalThis.openread.rtcHosts(
        (_, source) => {
          if (!source && !client.stopping) client.lost++
          client.source = source
        },
        () => true,
        () => {},
      )
      client.rtc.configure(true)
      return client
    })
  }, count)

  async function verify() {
    await page.waitForFunction(
      (id) => globalThis.clients.every(({ source }) => source?.books.has(id)),
      id,
    )
    const hashes = await page.evaluate(
      async (id) =>
        Promise.all(
          globalThis.clients.map(async ({ source }) => {
            const manifest = await source.manifest(id)
            const parts = await Promise.all(
              manifest.parts.map((_, index) => source.request(id, index)),
            )
            const data = await new Blob(parts).arrayBuffer()
            return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', data)).toHex()
          }),
        ),
      id,
    )
    assert.deepEqual(hashes, Array(count).fill(id))
    assert(await page.evaluate(() => globalThis.clients.every((client) => client.lost === 0)))
  }
  try {
    await verify()
    assert.equal(readers.size, count)
    assert(!readers.has(presence.get(1).pubkey))
    console.log(
      'PASS',
      count,
      'simultaneous Rust RTC clients, distinct signers, all SHA-256 verified',
    )
    await page.evaluate(() => {
      const client = globalThis.clients[0]
      client.stopping = true
      client.rtc.configure(false)
      client.stopping = false
      client.rtc.configure(true)
    })
    await verify()
    assert.equal(readers.size, count + 1)
    console.log('PASS replacement client with fresh key, surviving clients retained and verified')
  } catch (error) {
    console.log(
      'Ready clients:',
      await page.evaluate(
        () => globalThis.clients.filter((client) => client.source?.books.size).length,
      ),
    )
    throw error
  }
})
