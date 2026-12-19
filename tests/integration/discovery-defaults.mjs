import assert from 'node:assert/strict'
import { privateRelay } from '../fixtures/private-relay.mjs'
const relay = await privateRelay()
try {
  const p = await relay.open('reader')
  await p.addInitScript(() => {
    globalThis.queries = []
    const send = globalThis.WebSocket.prototype.send
    globalThis.WebSocket.prototype.send = function (data) {
      const [action, , ...rules] = JSON.parse(data)
      if (action === 'REQ' && rules.some((r) => r.kinds?.includes(20744)))
        globalThis.queries.push(this)
      return send.call(this, data)
    }
  })
  const input = new URL('../../OpenRead.html', import.meta.url)
  await p.goto(input.href)
  await p.waitForSelector('html[data-ready=true]')
  await p.waitForFunction(() => globalThis.queries.some((ws) => ws.readyState === 1))
  await p.click('#manageHosts')
  assert(await p.isChecked('#findRtc'))
  assert.equal(await p.locator('#replicaList [data-state]').count(), 0)
  await p.uncheck('#findRtc')
  await p.click('#saveHosts')
  await p.waitForFunction(
    () => globalThis.queries.length > 0 && globalThis.queries.every((ws) => ws.readyState === 3),
  )
  console.log('PASS fresh profile subscribed to 20744, UI opt-out closed discovery sockets')
  await p.reload()
  await p.waitForSelector('html[data-ready=true]')
  await p
    .locator('#networkDetails')
    .filter({ hasText: /[1-9]\d* relays?/ })
    .waitFor({ state: 'attached' })
  await p.click('#manageHosts')
  assert(!(await p.isChecked('#findRtc')))
  assert.equal(await p.evaluate(() => globalThis.queries.length), 0)
  assert.equal(await p.evaluate(() => globalThis.localStorage.getItem('openread.findRtc')), 'false')
  console.log(
    'PASS persisted opt-out, zero host subscriptions after reload with community relay online',
  )
  await p.check('#findRtc')
  await p.click('#saveHosts')
  await p.waitForFunction(() => globalThis.queries.some((ws) => ws.readyState === 1))
  await p.click('#add')
  assert(
    !(await p.isChecked('#remember')) &&
      !(await p.isChecked('#rights')) &&
      !(await p.isChecked('#reseed')) &&
      !(await p.isChecked('#replicaRights')),
  )
  assert.deepEqual(relay.errors, [])
  console.log('PASS manual re-enable, no automatic consent for sharing, seeding, or replicas')
} finally {
  await relay.close()
}
