# ![OpenRead](docs/banner.svg)

OpenRead is a peer-to-peer file transfer system for books. A browser can fetch different pieces of the same file from **WebRTC peers and read-only Rust hosts** in one download. Both paths use the same scheduler, integrity checks and recovery logic. The browser checks the complete file locally before saving or seeding it. It never renders the book.

[Contributing](CONTRIBUTING.md) · [Wire protocol](PROTOCOL.md) · [Security](SECURITY.md) · [Disclaimer](DISCLAIMER.md) · [Host operations](host/README.md) · [User guide](docs/usage.md) · [Tiếng Việt](docs/vi.md) · [Releases](https://github.com/GarfDev/OpenRead/releases/latest)

> **Usage disclaimer**
>
> You are responsible for what you download, open, store, share, seed and host. Check your rights before downloading or redistributing files. OpenRead cannot guarantee file safety, privacy or availability. The software is provided as is under the [MIT license](LICENSE). See [user and operator responsibilities](DISCLAIMER.md).

## Start developing

Use **Node.js 24 and npm** from the repository root. The browser build uses a checked-in WebAssembly module. Only changes to the shared screening code or native host require Rust.

```sh
git clone https://github.com/GarfDev/OpenRead.git
cd OpenRead
npm ci --ignore-scripts
npm run check
```

`check` runs Prettier, ESLint, Node's test runner and the HTML build. For a fast edit loop, run `node --test tests/swarm.test.mjs` while working on the scheduler, or `npm run build` and reload `OpenRead.html` after UI changes.

> Opening the app joins a public room and contacts Nostr relays and STUN servers. Peers may see your IP address and requested file IDs. Use synthetic fixtures for development. The unit tests run without joining a room.

## Architecture and tech stack

[WebRTC signaling](#1-webrtc-signaling-through-nostr) · [Request dispatch](#2-webrtc-and-http-in-one-scheduler) · [WebAssembly memory](#3-javascript-to-rust-via-webassembly)

The browser owns the catalog and decides which pieces to request. This keeps a browser-only swarm usable without an OpenRead backend. A Rust host adds an always-on source for operators who want to keep files available after closing a tab. It speaks a small HTTP API so it can run without a WebRTC stack or a browser process.

| Component               | Implementation                                                                   | Responsibility                                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Browser client          | [app.js](app.js), [catalog-view.js](catalog-view.js), [HTML and CSS](index.html) | Wires browser events to the catalog and renders search results, dialogs and transfer progress.                               |
| Catalog                 | [catalog.js](catalog.js), [library.js](library.js)                               | Tracks local copies, sharing consent and source availability. Filters and sorts results without a DOM.                       |
| Signaling and transport | [peer-network.js](peer-network.js), [Trystero](package.json), WebRTC             | Nostr relays carry connection signals. Connected browsers exchange catalogs and file bytes over WebRTC.                      |
| Transfer engine         | [swarm.js](swarm.js), Web Crypto, typed arrays                                   | Validates manifests, picks scarce pieces, retries requests and verifies SHA-256.                                             |
| Recovery                | [storage.js](storage.js), IndexedDB, sessionStorage                              | Stores complete files and partial bytes separately. The current tab retains the manifest, transfer token and sharing choice. |
| HTTP sources            | [webseeds.js](webseeds.js), Fetch, AbortController                               | Polls trusted origins and exposes their books and piece requests to the same scheduler as WebRTC.                            |
| Native host             | [Rust 2024](host/Cargo.toml), Tokio, Axum, SQLite FTS5, Serde, sha2              | Indexes a directory and serves manifests, pieces and the embedded web app on Linux and macOS.                                |

[build.mjs](build.mjs) bundles `app.js` with esbuild and inlines it into `index.html`. The resulting **[OpenRead.html](OpenRead.html) is a tracked build artifact**. Edit the sources and rebuild it before committing. The Rust binary embeds that exact file with `include_str!`, so rebuild the HTML before compiling the host when changing both.

## 1. WebRTC signaling through Nostr

[connect()](peer-network.js) calls Trystero’s `joinRoom()` with app ID `openread-p2p-v3` and room `community`. Trystero exchanges signaling events over WebSockets. STUN helps each browser discover a server-reflexive ICE candidate, the address and port seen outside its NAT.

![Sequence diagram of two Trystero peers gathering addresses with STUN, exchanging SDP offers and answers through Nostr, and opening a direct WebRTC data channel.](docs/signaling.svg)

This is one successful connection. Candidate gathering can overlap signaling. ICE tests candidate pairs, then DTLS secures the selected path. The browsers carry SCTP data over that path. OpenRead configures no TURN fallback, so two peers can reach the same relays and still fail to connect.

Once a peer joins, [listen()](peer-network.js) uses Trystero actions for catalog snapshots and piece requests. It also accepts legacy `have` messages. The [wire protocol](PROTOCOL.md) documents message sizes, content IDs and compatibility.

### Searching beyond the loaded page

[Catalog.rows()](catalog.js) filters one sorted snapshot until the source inventory, sort order or transfer state changes. Typing updates this local view immediately. After a 350 ms pause, the [browser](app.js) sends 3–192 character queries to compatible configured hosts and up to three volunteer peers. Each volunteer can ask three more volunteers once. The browser cancels superseded searches and merges results by digest. This bounded search can miss books in other parts of the network.

[discovery.js](discovery.js) separates search from file transport. In a path A → B → C, B returns a listing from C. After confirmation, B passes a one-time room ticket from C to A. A opens a separate WebRTC connection to C for the selected digest. B sees the query and introduction but handles no pieces. Browsers only accept incoming search requests and introductions after opting in under **Hosts** for this session. A NAT or firewall can still prevent the direct connection.

[The Rust index](host/src/search.rs) stores lowercase filename trigrams in a contentless SQLite FTS5 table. Each row ID points into the same immutable catalog revision. Full SHA-256 queries use the existing ordered map. The host reuses an unchanged index and builds replacements outside the catalog write lock. [The HTTP adapter](webseeds.js) loads one page of summaries, caches 12 queries per revision in memory and fetches piece hashes on demand.

Run `node search-benchmark.mjs` for Chrome input-to-layout timings and `cargo test --release --locked --manifest-path host/Cargo.toml million_titles -- --ignored --nocapture` for the isolated index. Both use synthetic data. `node discovery-test.mjs` uses three Chrome instances and public signaling to check volunteer consent, two-hop discovery and a byte-exact direct transfer.

## 2. WebRTC and HTTP in one scheduler

[Catalog.updateSource()](catalog.js) maintains a single source map. [The WebRTC adapter](peer-network.js) registers each connection under `peer:<id>`. [observeHost()](webseeds.js) supplies optional HTTP sources under `host:<origin>`. Hosts come from the page origin or explicit configuration. Peer catalogs cannot add URLs.

![Catalog and HTTP adapters feed a shared source map. The scheduler picks a source for each index. Trystero and Fetch both return a Uint8Array to the same verifier.](docs/transport.svg)

The diagram shows two concurrent requests for **different indices**. [providers()](swarm.js) checks each source against the pinned manifest, then `pickPiece()` chooses the rarest available piece. Every source implements the same asynchronous operation. The scheduler passes the pinned book ID, the piece index and the transfer’s abort signal.

```js
const data = await source.request(job.id, index, signal)
```

Both adapters return a `Uint8Array`. [acceptPiece()](swarm.js) checks its length and SHA-256 before writing to the transfer buffer. Checkpoint recovery uses the same function. A transport error puts the source on cooldown for five seconds. Invalid bytes exclude it for the rest of the transfer. The [integration test](host-test.mjs) stops one HTTP source mid-request and compares the final bytes.

### Checkpoint recovery

[storage.js](storage.js) keeps the manifest and a random transfer token in `sessionStorage`. IndexedDB stores verified pieces under `[started, token, index]`. On a same-tab reload within 24 hours, `restoreCheckpoint()` rehashes the saved pieces. The [WebKit test](ipad.mjs) corrupts index 0 and leaves index 4 missing, then asserts the only requested offsets are `0` and `1,048,576`.

## 3. JavaScript to Rust via WebAssembly

The [screening crate](host/screen/src/lib.rs) compiles to a native library for the host and a WebAssembly module for the browser. [screen.js](screen.js) caches the compiled module and creates a fresh instance per file. The two exported functions are `reserve(len)` and `check(name_len)`.

![The JavaScript wrapper reserves eight filename bytes plus N file bytes in Wasm memory. Rust splits the buffer at byte eight and calls the same accepts function used by the native host.](docs/screening.svg)

In this example `demo.pdf` occupies eight UTF-8 bytes. `reserve()` resizes a Rust vector and returns its offset in linear memory. JavaScript creates a view **after** the allocation, writes the encoded name followed by the file, and passes the name’s byte length to `check()`. Rust splits the buffer at that offset. A non-ASCII filename can take more bytes than its JavaScript string length.

[Book::index](host/src/library.rs) calls `accepts()` directly and can additionally require [ClamAV over a Unix socket](host/src/clamd.rs). In the browser, a rejection or WebAssembly trap becomes `BlockedFile`. The complete file must pass before saving or seeding, even if every hash matches. See the [screening limits](SECURITY.md#file-screening) and [regression tests](tests/security.test.mjs).

## Work on the Rust host

Use stable Rust with edition 2024 support on Linux or macOS. After the browser build, run these commands from the repository root.

```sh
cargo test --locked --manifest-path host/Cargo.toml
npm run test:host
```

The integration test starts two loopback hosts with temporary files. It checks the HTTP contract, disconnects one source during a Chrome download and compares the saved bytes. For the API checks alone, use `OPENREAD_API_ONLY=1 npm run test:host` without Chrome.

To inspect the protocol manually, start a host with a temporary fixture. Stop it with Ctrl-C.

```sh
books=$(mktemp -d)
printf 'OpenRead development fixture\n' > "$books/example.txt"
cargo run --locked --manifest-path host/Cargo.toml -- --share "$books"
```

In another terminal, run `curl -fsS http://127.0.0.1:7331/openread/v1/catalog`. The single piece in this fixture has the same SHA-256 as the whole file. Use its `id` in `GET /openread/v1/pieces/{id}/0` to retrieve the original bytes.

[host/src/library.rs](host/src/library.rs) handles scanning, file identity and piece reads. [config.rs](host/src/config.rs) parses CLI arguments. [main.rs](host/src/main.rs) starts the listener and rescans the directory. [http.rs](host/src/http.rs) serves the current snapshot, handles conditional requests and bounds concurrent reads. Changes to either side of the HTTP contract should also exercise [host-test.mjs](host-test.mjs).

## Changing file checks

Run `rustup target add wasm32-unknown-unknown`, then `npm run build:screen` and `npm run check` from the repository root. Check in both `screen.generated.js` and `OpenRead.html` along with the Rust change. The module includes the dependency licenses. Use [synthetic security fixtures](tests/security.test.mjs) and run `npm run test:host` for the browser-to-host boundary. Keep the browser format list in sync with the Rust policy.

## Where to contribute

| Change                               | Start here                                                                                           | Verify with                                                        |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Catalog, availability or consent     | [catalog.js](catalog.js), [catalog-view.js](catalog-view.js)                                         | `node --test tests/catalog.test.mjs`                               |
| WebRTC sessions or reconnects        | [peer-network.js](peer-network.js)                                                                   | `node --test tests/peer-network.test.mjs`                          |
| Scheduling, integrity or source loss | [swarm.js](swarm.js)                                                                                 | `node --test tests/swarm.test.mjs`                                 |
| Formats, genres or publication dates | [library.js](library.js), [swarm.js](swarm.js), [host file filters](host/src/library.rs)             | `npm test` and `npm run test:ui`                                   |
| UI, language or theme                | [index.html](index.html), [labels.js](labels.js), [preferences.js](preferences.js), [app.js](app.js) | `npm run build` then `npm run test:ui`                             |
| Host discovery or failover           | [webseeds.js](webseeds.js), [app.js](app.js)                                                         | `npm test` and `npm run test:host`                                 |
| Reload recovery or tab suspension    | [storage.js](storage.js), [app.js](app.js)                                                           | [Opt-in browser tests](CONTRIBUTING.md#optional-real-network-test) |

The UI suite uses desktop Chrome. The optional network suites contact public infrastructure and cover WebRTC, browser suspension and WebKit emulation. Physical iPad Safari remains [a separate device check](CONTRIBUTING.md#physical-ipad).

The file limit is **250 MiB** (1,000 pieces). A browser tab can download one book at a time, seed up to 50 complete books and join a room of up to 10 participants. The browser still buffers a full download. For files above 20 MiB it transfers the buffer to a worker for screening. WebAssembly and hashing also need memory, so large scans can exceed a mobile device's budget.

The Rust host has **no fixed book count limit**. It indexes metadata and piece hashes, opens a checked file handle for each read and releases it immediately. [Catalog pages](PROTOCOL.md#optional-web-seed-protocol-v2) contain up to 50 summaries. Search covers the host’s indexed directory. **Load more** extends local browsing and filters. Run [the large library test](large-test.mjs) with `npm run test:large` to exercise 1,001 books under a 64-descriptor limit and compare a 250 MiB download against its original SHA-256.

Before opening a PR, run `npm run check` and review the generated HTML diff. Include a regression test for behavior changes. Document wire changes in [PROTOCOL.md](PROTOCOL.md) and change the room namespace for incompatible peer messages. See [CONTRIBUTING.md](CONTRIBUTING.md) for the full checklist.

## License

[MIT](LICENSE) covers the code, documentation and included sample stories. Bundled dependencies retain their license notices. Rights to third-party books remain with their respective owners.
