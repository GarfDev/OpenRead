# Native RTC reader

[Unified Peer Protocol 1](../../protocol/unified.md) adds direct `lookup` when the serving endpoint advertises numeric `upp: 1`. Existing clients continue to use their original binding.

For browser builds, bundle [index.js](index.js) and [reader.js](reader.js) with `nostr-tools` 2.26.1. The reader uses the platform's WebSocket, WebRTC and Web Crypto implementations. No registry publication or OpenRead UI is required. See the [wire specification](../../protocol/host-wire.md).

## Standalone checkout

The [native protocol](../../protocol/host-wire.md) and [shared vectors](../../protocol/vectors/host.json) ship alongside this package in the SDK export. From the export root, use Node 24 and a populated cache.

```sh
npm ci --prefix packages/sdk-js --ignore-scripts --offline --no-audit --no-fund
npm test --prefix packages/sdk-js
```

The library itself requires only `nostr-tools`. The example uses `ws` as a development dependency. The SDK and offline checks need neither the web application nor a Rust checkout.

## Browser use

Supply an explicitly approved relay and a previously selected file identity. The application owns consent, content policy, rendering and storage.

```js
import { connect } from './packages/sdk-js/index.js'

async function read(relay, query, selected, signal) {
  const host = await connect({ relay, signal })
  try {
    const revision = await host.ping()
    const rows = await host.search(query)
    const book = rows.find((row) => row.id === selected.id && row.size === selected.size)
    if (!book) return null
    const bytes = await host.download(book)
    return { revision, bytes }
  } finally {
    host.close()
  }
}
```

- `connect({ relay, hostKey?, signal? })` selects one fresh signed announcement. Pin the ephemeral host public key with `hostKey` if known. Supply WSS or loopback WS at 127.0.0.1, without credentials, query or fragment. There are no default endpoints, STUN servers, retries or HTTP fallbacks. Setup expires after 45 seconds. Aborting ends the session. Signaling stops once the data channel opens.
- `createReader(channel, capabilities)` accepts an already authenticated, open data channel and decrypted capabilities. It owns the channel callbacks and closes the channel on a framing error or timeout. Call methods sequentially. Keep a long-lived connection active with a ping every ten seconds when idle.
- `ping()` returns a revision. `search(query)` returns up to 50 summaries. Check `textSearch` to see whether folded search was negotiated. Use `search(query, { legacy: true })` for an explicit phrase search. Digest queries always use legacy search. Empty results differ from rejected calls. Recheck availability when a revision changes.
- `manifest(id)` fetches one manifest. `piece(manifest, index)` verifies one piece against that manifest. Check the final digest independently if assembling pieces yourself. `download({ id, size })` obtains a fresh manifest and verifies every piece and the assembled file. It returns a Uint8Array, holding up to 250 MiB plus hashing overhead in memory. Set a smaller application limit before calling it on constrained devices. `sha256(bytes)` returns lowercase hex. Integrity alone cannot establish authorship or safety. Screen the bytes independently. Never treat a remote filename as a path.
- `close()` ends pending requests. The SDK uses a 12-second deadline and paces sends within the host's limits. On `Unavailable`, check the current source or choose another approved source. Do not interpret a timeout as withdrawal.

## Isolated example

Use Node 24, the installed repository dependencies, stable Rust with edition 2024 and a populated locked Cargo cache. Run from the repository root. The first command is offline. The second builds the Rust host and [test-only WebRTC adapter](loopback.rs) using the same locked third-party crates. The adapter exchanges SDP and data channel messages with Node over private pipes. It has no catalog or OpenRead request implementation. The example supplies it through `connect`'s optional `createPeer` factory.

```sh
node --test packages/sdk-js/conformance.test.mjs
node packages/sdk-js/build-loopback.mjs
```

Run the example **only in an environment that blocks all non-loopback traffic**. The host enables RTC for a disposable synthetic share. Even with a loopback HTTP listener, native ICE can bind a wildcard UDP socket. On macOS, supply a trusted loopback-only sandbox profile in `LOOPBACK_PROFILE`. If isolation is unavailable, stop after the offline checks.

```sh
sandbox-exec -f "${LOOPBACK_PROFILE:?loopback-only profile required}" node packages/sdk-js/example.mjs
```

With a detached SDK, supply the absolute path of a separate test host manifest as the first argument to `node packages/sdk-js/build-loopback.mjs`. This builds the host and its test adapter together. Set `OPENREAD_HOST` to the absolute path of the resulting openread-host before running the sandboxed example. Alternatively, supply a previously built pair without a host checkout.

The default host is `apps/host/target/debug/openread-host`. Set `OPENREAD_HOST` to its absolute path when using another target directory. The adapter must be beside it. The relay is temporary and bound to 127.0.0.1. No external relay, ICE server, website or preloaded catalog is used. Expect signed kinds 20744–20746, a folded Vietnamese search, a legacy match, a miss and a 570,000-byte transfer over three pieces. The SHA-256 must equal `2f293e45ff1e45cb7510b81b21c731aa5c3cf2263a30c8898cf3d7712e7ff203`. The example removes the fixture file and requires a changed revision, empty digest search and rejection of both the manifest and an earlier pinned piece.
