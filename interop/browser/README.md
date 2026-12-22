# One Python reader for browser and native sources

[Unified Peer Protocol 1](../../protocol/unified.md) adds direct `lookup` when the serving endpoint advertises numeric `upp: 1`. Existing clients continue to use their original binding.

To implement your own reader, use just the [application contract](../../protocol/browser-wire.md), [transport binding](../../protocol/browser-transport.md) and [vectors](../../protocol/vectors/browser.json). No Rust service, account, catalog server or specific relay operator is required. Two endpoints still need an approved common rendezvous and a working ICE path.

This example reads one synthetic TXT file from one consenting peer. Python handles the application, binary framing, search, validation and withdrawal. A Node process manages Nostr signaling and identity. It launches a blank page in Chrome for the standard WebRTC transport. Its only direct library dependencies are ws, nostr-tools, @noble/curves and playwright-core. No product, SDK or Trystero module is loaded by either reader process.

## Offline checks

Use Python 3.9+ on Unix, Node 24 and a local npm cache containing the locked packages. Export the reader with its [shared fixtures](../../protocol/vectors/browser.json) from a committed revision. From the export root or the repository root run

```sh
cd interop/browser
npm ci --offline --ignore-scripts --no-audit --no-fund
python3 -B conformance.py
node --test conformance.mjs page-conformance.mjs
```

The Python checks reproduce and parse 16 inline frames, every header and both chunks of a bulk transfer, the example file and withdrawal, malformed frame refusals and Vietnamese folding. Node checks topic derivation, signed messages at a fixed clock, the offer, answer and candidate envelopes in both directions, endpoint and user IDs and both sides' proofs. These examples are deterministic. Live associations use new identities.

## Local demonstration

Use an isolated machine profile restricted to loopback with an installed Chrome. Only use synthetic files. From the same reader directory, inside a loopback-only sandbox with the locked dependencies installed, run

```sh
node publisher-test.mjs /absolute/path/OpenRead.html
```

The first argument selects a publisher. An optional second argument selects an external reader.py. The example reader itself needs no repository paths. Only the offline conformance checks read the shared vectors. The test starts an ephemeral WebSocket relay on 127.0.0.1 that forwards matching Nostr events without storage or book data. It opens the publisher with an invitation, approves that relay, removes external ICE servers from the test configuration, and shares an in-memory TXT file through the UI. The publisher and consumer use different URL paths on the same relay. The harness supplies no listing, fingerprint, digest, peer ID or SDP to the reader. It checks the result independently before withdrawing the file through the UI.

To use another compatible local relay and willing publisher, start both first. With the relay's loopback port in PORT, run the following in the detached directory

```sh
python3 -BI reader.py "ws://127.0.0.1:${PORT}/reader" "vuon doc lap" --fetch --watch
```

The publisher must permit direct queries and list one matching ASCII-named TXT file in its compact catalog. The reader requires explicit fetch consent. It matches words in name, title and author, fetches serially, limits the demo to 4 MiB, verifies every piece and the complete SHA-256, then prints a receipt. It never saves, executes or republishes the file. With watch enabled, stop seeding within 15 seconds after verification. Success requires a replacement snapshot, an empty fresh search and explicit correlated refusals for both manifest and piece. A disconnected channel fails this check.

The demo intentionally supports one candidate, a single relay, a short setup window and no retransmission after a failed session. It is a direct-profile example. It does not implement multi-hop lookup, private rooms, TURN, index replication or all file formats. Real networks may need STUN or separately approved TURN. The local test cannot establish WAN reachability, resistance to abuse or behavior under load.

The expected result for the synthetic book is 524325 bytes in three pieces with SHA-256 `171929fc88d817ab5cdbecbfdbb3545d2575b33144c1cec0afaf9c3bb28e0656`, followed by a withdrawal receipt for the same ID. Only the publisher harness knows the expected file before the exchange.

## One reader, two carriers

From the repository root under loopback isolation, with local dependencies installed and the standalone HTML and native binary built, run

```sh
node interop/browser/publisher-test.mjs OpenRead.html
node interop/browser/publisher-test.mjs --native
```

The second test accepts an absolute OPENREAD_HOST binary path. Both use the same Python application logic, synthetic file, title, ISBN-10 metadata and ISBN-13 query. Only the native run starts a host. Use EXPECT_LOOKUP=find for an older browser or EXPECT_LOOKUP=search2 for an older host supporting text search. The switches assert the observed negotiation. They do not force an operation.

To consume a native source directly use `python3 -BI reader.py "ws://127.0.0.1:${PORT}" "vuon doc lap" --native --isbn 9780306406157 --fetch --watch`. The native bridge verifies signed signaling, uses a blank Chrome data channel and maps replies to JSON lines. The native reader waits for a revision change and rechecks the query. It does not require a pushed browser snapshot. Neither path uses HTTP for discovery or file data.

## Standalone provider and mixed sources

Export just this directory and install the locked dependencies as above. In the isolated loopback sandbox run

```sh
node publisher-test.mjs --provider
```

[provider.mjs](provider.mjs) implements the [native RTC binding](../../protocol/host-wire.md) using Node for signaling and a blank Chrome page for WebRTC. The Python client discovers this source, looks up the synthetic TXT by Vietnamese text and ISBN, checks all three pieces and the file, and checks withdrawal. This run requires no application, Rust host, SDK or catalog service. It covers one session and one fixture. It is a separate implementation within this project. Independent outside authorship remains untested.

From the repository root, with a built debug host and the same sandbox, compare two consenting sources for the same bytes

```sh
node interop/browser/publisher-test.mjs OpenRead.html --paired
node interop/browser/publisher-test.mjs OpenRead.html --paired --alternate
```

The first pairs the web publisher with Rust. The second pairs it with the standalone provider. The lab relay restricts native discovery to the reader. The standalone leg uses loopback offers only. After the mixed transfer the publisher withdraws. The test checks that the reader keeps its private copy, removes only that synthetic copy through the UI and downloads again from the remaining source.

## Signed page and permitted file handoff

This is a separate implementation written by the same team. The Node endpoint in [mirror.mjs](mirror.mjs) uses the standalone Chrome carrier. It imports no application or SDK module. The harness drives a real web publisher and reader using the supplied standalone HTML. It needs no native host. Use Node 24, Chrome and the loopback-only isolation described above. From the repository root, export just the example and the public vectors to an empty directory.

```sh
OUT=$(mktemp -d)
HTML=$PWD/OpenRead.html
git archive HEAD interop/browser protocol/vectors | tar -x -C "$OUT"
cd "$OUT/interop/browser"
npm ci --offline --ignore-scripts --no-audit --no-fund
node --test page-conformance.mjs
node publisher-test.mjs "$HTML" --handoff
```

The offline test reads [one signed insertion and deletion](../../protocol/vectors/index-pages.json). To use a separately downloaded vector, run `node page-conformance.mjs /path/to/index-pages.json`. The live run generates fresh keys. It checks publication off, cache off, a full page, an insertion, a per-file grant, a deletion with no replacement rows, loss of the publisher, repair from a consenting mirror, a verified download, removal of that copy as a source, and a fresh connection to the receiving cache. Allow about one minute for the real expiry check.

This example implements one slot, one peer per session, inline frames and one explicitly permitted ASCII TXT up to 8 KiB. It uses direct catalog changes and signed expiry. It does not subscribe to relay stops, persist grants, implement background repair scheduling or cover arbitrary content. The original page does not authorize any transfer. The harness supplies a synthetic local file grant to the separate endpoint. Each browser uses its own UI choices. Keys and sessions on this machine do not establish independent ownership.
