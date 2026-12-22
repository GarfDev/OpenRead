# A direct browser reader without the product SDK

To implement your own reader, use just the [application contract](../../docs/browser-wire.md), [transport binding](../../docs/browser-transport.md) and [vectors](vectors.json). No Rust service, account, catalog server or specific relay operator is required. Two endpoints still need an approved common rendezvous and a working ICE path.

This example reads one synthetic TXT file from one consenting peer. Python handles the application, binary framing, search, validation and withdrawal. A Node process manages Nostr signaling and identity. It launches a blank page in Chrome for the standard WebRTC transport. Its only direct library dependencies are ws, nostr-tools, @noble/curves and playwright-core. No product, SDK or Trystero module is loaded by either reader process.

## Offline checks

Use Python 3.9+ on Unix, Node 24 and a local npm cache containing the locked packages. Copy this directory somewhere outside the application tree. From that copy run

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
python3 -B conformance.py
node --test conformance.mjs
```

The Python checks reproduce and parse 16 inline frames, every header and both chunks of a bulk transfer, the example file and withdrawal, malformed frame refusals and Vietnamese folding. Node checks topic derivation, signed messages at a fixed clock, the offer, answer and candidate envelopes in both directions, endpoint and user IDs and both sides' proofs. These examples are deterministic. Live associations use new identities.

## Local demonstration

Use an isolated machine profile restricted to loopback with an installed Chrome. Only use synthetic files. From the project root, with the lab's loopback sandbox active and the usual test dependencies installed, run

```sh
node tests/integration/browser-wire.mjs /absolute/path/OpenRead.html /absolute/path/to/copy/reader.py
```

The first argument selects a publisher. The test starts an ephemeral WebSocket relay on 127.0.0.1 that forwards matching Nostr events without storage or book data. It opens the publisher with an invitation, approves that relay, removes external ICE servers from the test configuration, and shares an in-memory TXT file through the UI. The publisher and consumer use different URL paths on the same relay. The harness supplies no listing, fingerprint, digest, peer ID or SDP to the reader. It checks the result independently before withdrawing the file through the UI.

To use another compatible local relay and willing publisher, start both first. With the relay's loopback port in PORT, run the following in the detached directory

```sh
python3 -BI reader.py "ws://127.0.0.1:${PORT}/reader" "vuon doc lap" --fetch --watch
```

The publisher must permit direct queries and list one matching ASCII-named TXT file in its compact catalog. The reader requires explicit fetch consent. It matches words in name, title and author, fetches serially, limits the demo to 4 MiB, verifies every piece and the complete SHA-256, then prints a receipt. It never saves, executes or republishes the file. With watch enabled, stop seeding within 15 seconds after verification. Success requires a replacement snapshot, an empty fresh search and explicit correlated refusals for both manifest and piece. A disconnected channel fails this check.

The demo intentionally supports one candidate, a single relay, a short setup window and no retransmission after a failed session. It is a direct-profile example. It does not implement multi-hop lookup, private rooms, TURN, index replication or all file formats. Real networks may need STUN or separately approved TURN. The local test cannot establish WAN reachability, resistance to abuse or behavior under load.

## Running the publisher fixture outside the checkout

The publisher harness is optional. The consumer works without it. To repeat the controlled demonstration, copy `tests/integration/browser-wire.mjs` into the detached reader directory beside `reader.py`. It uses the same four installed dependencies. Provide the publisher HTML separately. In the loopback-only lab, from the detached reader directory run

```sh
node browser-wire.mjs /absolute/path/OpenRead.html "$PWD/reader.py"
```

The expected result for the synthetic book is 524325 bytes in three pieces with SHA-256 `171929fc88d817ab5cdbecbfdbb3545d2575b33144c1cec0afaf9c3bb28e0656`, followed by a withdrawal receipt for the same ID. Only the publisher harness knows the expected file before the exchange.
