# ![OpenRead](docs/banner.svg)

OpenRead downloads books in 256 KiB pieces. A browser can fetch one piece over WebRTC and the next over HTTP from an optional Rust host. Both paths share a scheduler, SHA-256 verification and file screening.

[Contributing](CONTRIBUTING.md) · [Protocol](PROTOCOL.md) · [Security](SECURITY.md) · [Host guide](host/README.md) · [User guide](docs/usage.md) · [Tiếng Việt](docs/vi.md) · [Releases](https://github.com/GarfDev/OpenRead/releases/latest)

> Opening the app joins a public network. Peers may see your IP, search terms and requested file IDs. Use synthetic fixtures for testing. Check your rights before downloading or sharing books. [Disclaimer](DISCLAIMER.md)

## Build the browser client

Use Node.js 24 and npm. The repository includes the compiled WebAssembly module, so browser-only changes need no Rust toolchain.

```sh
git clone https://github.com/GarfDev/OpenRead.git
cd OpenRead
npm ci --ignore-scripts
npm run check
```

`npm run check` runs Prettier, ESLint, the offline tests and [the esbuild bundle](build.mjs). Edit the sources and commit the rebuilt [OpenRead.html](OpenRead.html). The Rust host embeds that file with `include_str!`, so build the HTML first.

## Where to contribute

| Change                               | Source                                                                                                                                   | Focused test                                                |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Interface and translations           | [index.html](index.html), [app.js](app.js), [catalog-view.js](catalog-view.js), [labels.js](labels.js), [preferences.js](preferences.js) | `npm run test:ui` in Chrome                                 |
| Catalog, filters and sharing consent | [catalog.js](catalog.js), [library.js](library.js)                                                                                       | `node --test tests/catalog.test.mjs`                        |
| WebRTC and volunteer search          | [peer-network.js](peer-network.js), [peer-index.js](peer-index.js), [discovery.js](discovery.js)                                         | `node --test tests/peer*.test.mjs`                          |
| HTTP sources and search results      | [webseeds.js](webseeds.js), [search.rs](host/src/search.rs), [replicas.rs](host/src/replicas.rs)                                         | `node --test tests/webseeds.test.mjs tests/search.test.mjs` |
| Scheduling and integrity             | [swarm.js](swarm.js)                                                                                                                     | `node --test tests/swarm.test.mjs`                          |
| Checkpoints and tab suspension       | [storage.js](storage.js)                                                                                                                 | [Browser tests](CONTRIBUTING.md#optional-real-network-test) |
| File screening                       | [screen.js](screen.js), [Rust checks](host/screen/src/lib.rs)                                                                            | `node --test tests/security.test.mjs`                       |

## WebRTC signaling through Nostr

Trystero joins `community` under `openread-p2p-v3`. Nostr relays carry signaling messages over WebSockets. STUN tells each browser which IP and port its NAT exposes. ICE tests candidate pairs. WebRTC then carries SCTP data over DTLS.

![Two browsers exchange SDP through Nostr and test a direct WebRTC path using STUN candidates.](docs/signaling.svg)

OpenRead has no TURN fallback. Two browsers can reach the same relays and still fail to connect.

## Search and peer discovery

The browser filters local rows immediately. After 350 ms it sends a 3–192 character query to configured hosts and up to three volunteers. Volunteers participate by default. **Hosts → Help peers search** saves the preference separately from file sharing.

A browser seeding `Orchard.txt` assigns the trigrams `orc`, `rch`, `cha` and the remaining trigrams to 64 slots. Rendezvous hashing picks up to two directly connected volunteers per slot. Each volunteer builds an inverted index from the shared summaries it already receives. A search for `orchard` looks up `orc` and checks the entire substring against those candidates. A digest gets its own posting.

If A finds C’s book through B, B answers from RAM. C receives a request for the selected digest when A asks to download. B passes C’s room ticket to A. The file travels directly from C to A. A departing neighbor triggers reassignment. Coverage depends on the current connections and replica count.

The Rust host indexes lowercase filename trigrams in a contentless SQLite FTS5 table. Each row ID points into one immutable catalog revision. Exact SHA-256 queries use the ordered book map. The host builds a replacement index outside the write lock only when the revision changes. The browser loads 50 summaries per page and caches up to 12 queries per host revision.

[Rust discovery](host/src/discovery.rs) subscribes to signed Nostr announcements by default. A host advertises only when its operator sets `--public-origin`. The HTTPS catalog must confirm the key in the announcement. The browser still asks before contacting a suggested origin.

[Replicas](host/src/replicas.rs) stream each neighbor’s summaries into a temporary SQLite FTS5 database. The host checks the complete catalog revision before publishing it. There is no fixed peer or title count. Search reads local indexes and returns matching hosts in pages. Disk usage and work per query grow with the libraries indexed. Browser WebRTC and Rust HTTPS discovery still reach different peer sets. [Host configuration](host/README.md#neighbor-indexes)

## WebRTC and HTTP in one scheduler

[Catalog.updateSource()](catalog.js) registers direct peers by ID and HTTP hosts by origin. Only the page origin and user-configured hosts qualify as HTTP destinations. A listing carries enough information to find sources. The browser requests piece hashes when the user confirms a download.

![Trystero and Fetch return bytes for different piece indices to the same verifier.](docs/transport.svg)

`pickPiece()` prioritizes the rarest missing piece. Up to four requests run concurrently through the same adapter interface.

```js
const data = await source.request(job.id, index, signal)
```

`acceptPiece()` checks the length and SHA-256 of each `Uint8Array`. Transport errors put a source on cooldown for five seconds. Invalid bytes exclude it for the rest of the transfer.

The tab keeps its manifest and transfer token in `sessionStorage`. IndexedDB stores verified pieces under `[started, token, index]`. On reload within 24 hours, `restoreCheckpoint()` rehashes the saved pieces. [The WebKit test](ipad.mjs) damages piece 0 and omits piece 4, then checks that the browser requests only offsets 0 and 1,048,576.

## File screening in Rust and WebAssembly

The browser verifies the whole file before saving or seeding it. [screen.js](screen.js) caches the compiled module and creates a fresh instance per file. The native host calls the same Rust `accepts()` function and can also require [ClamAV](host/README.md#clamav).

![JavaScript writes the UTF-8 filename and file bytes into Wasm memory. Rust splits the buffer at the filename byte length.](docs/screening.svg)

Create the typed array **after** `reserve(len)` because allocation can grow Wasm memory. Pass the UTF-8 byte length of the filename to `check(name_len)`. JavaScript string length can differ for non-ASCII names.

For screening changes, keep the browser format list in sync with Rust. Commit both `screen.generated.js` and `OpenRead.html`.

```sh
rustup target add wasm32-unknown-unknown
npm run build:screen
npm run check
```

## Rust host

Use stable Rust with edition 2024 support on Linux or macOS. [Tokio and Axum](host/src/http.rs) serve the catalog and pieces. [The scanner](host/src/library.rs) checks file identity on every read and releases the handle immediately. Memory use grows with filenames and piece hashes.

```sh
cargo test --locked --manifest-path host/Cargo.toml
npm run test:host
```

[The host test](host-test.mjs) stops one of two loopback sources during a Chrome download and compares the saved bytes. Use `OPENREAD_API_ONLY=1 npm run test:host` without Chrome. See [CONTRIBUTING.md](CONTRIBUTING.md) for benchmarks, large files and network tests.

## License

[MIT](LICENSE) covers the code, documentation and sample stories. Dependencies retain their licenses. Third-party books retain their own terms.
