// One process per synthetic rendezvous. The parent can change availability
// but never reads or forwards a subscription, peer address or signaling frame.
import { privateRelay } from './private-relay.mjs'
if (!process.send) throw Error('Run from the island trial')
const relay = await privateRelay()
process.on('message', (online) => process.send(relay.setOnline(online)))
process.on('disconnect', async () => {
  await relay.close()
  if (relay.errors.length) process.exitCode = 1
})
process.send(relay.url)
