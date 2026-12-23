# ![OpenRead](docs/banner.svg)

**Source candidate [v1.6.0-rc.1](docs/1.6.0-rc.1.md)** · **Latest stable downloads [v1.0.1](https://github.com/GarfDev/OpenRead/releases/tag/v1.0.1)**

OpenRead is a peer-to-peer book catalog and downloader. The browser client fits in one HTML file. The optional Rust host serves a directory over HTTP, indexes other libraries and can join browsers directly over WebRTC.

[Contributing](CONTRIBUTING.md) · [Wire protocol](PROTOCOL.md) · [Security](SECURITY.md) · [Rust host](apps/host/README.md) · [User guide](docs/usage.md) · [Tiếng Việt](docs/vi.md) · [Releases](https://github.com/GarfDev/OpenRead/releases/latest)

> Discovery is on by default. To opt out, choose **Hosts → Community relay → Forget relay and turn off discovery**. To avoid the first connection, open the file with `#invite` while offline. Relays and peers can see your IP. Search recipients can record your terms. Use synthetic files for tests and check distribution rights before seeding. [Disclaimer](DISCLAIMER.md)

Search by title, author or ISBN. Results come from saved files and connected sources. Press **Enter** to focus the first result.

## Try the stable release on two computers

1. Download [OpenRead.html](https://github.com/GarfDev/OpenRead/releases/download/v1.0.1/OpenRead.html) on both computers. [Verify the file](CONTRIBUTING.md#verify-a-download) before opening it in desktop Chrome. No installation or host setup is required.
2. On the first computer, choose **Share** and select a file you have permission to distribute. Confirm permission, select **Start seeding** and keep the tab open.
3. On the second, search for its title. Select **Download** and leave sharing unchecked.

Closing the first tab stops it from seeding. To finish the download, you need a reachable source for each missing piece. Some networks block direct WebRTC connections, and you can optionally add a trusted TURN relay under **Hosts** for new connections. See [Interrupted downloads](docs/usage.md#interrupted-downloads).

## Volunteer peers in the source candidate

A browser or a Rust host can supply books. Neither has priority because of its implementation. [Unified Peer Protocol 1](protocol/unified.md) lets a reader use the same lookup, manifest and piece operations over two different WebRTC bindings. The reader selects a binding and capabilities per connection.

![Approved Nostr relays introduce peers. Browser room v3 and native RTC v1 carry UPP 1 over WebRTC. Indexing and sharing copies require separate decisions.](docs/peers.svg)

Nostr handles rendezvous. Search terms and pieces travel over the data connection. A relay acknowledgment cannot tell you whether a source has a book. A reader can use an index hint to locate a source, then verify the downloaded bytes. Sharing a copy requires its own permission. Older peers keep their existing search operations.

## Reader cost on loopback

![Reader control p95 fell from 57,339 to 42,195 bytes in mixed rooms and rose from 31,356 to 31,412 bytes in same-version rooms. Budget 32,768 bytes.](docs/reader-cost.svg)

[Before and after the connection change](docs/peer-handoff.md#mixed-startup-comparison), three Chrome runs per configuration went from 12 profiles to 6. Each row covers six reachable cold reads. All six verified the file in each configuration. With this sample size p95 is the maximum. Control counts WebSocket and UDP bytes through verification, less one file payload.

**Mixed with v1.0.1.** Two simultaneous RTC pairs fell from 2/6 reads to 0/6. **Five of six reads still exceeded 32 KiB.** Reachable group p95 fell from 76,746 to 69,848 B. Including three isolated timeouts, total group traffic across all nine request windows rose from 828,996 to 877,664 B.

**Same version.** All six reads stayed within budget in both builds. These comparisons use `deab8a2` and `627328f` on one computer. They measure the setup change, with no WAN or physical mobile measurements.

**Split catalogs.** [Two Rust hosts](docs/peer-handoff.md#split-catalog-search) served 10,000 synthetic titles each. Chrome matched all three early lookups and all 13 expected result lists, including Vietnamese titles, ISBNs and two misses. One query returned 220 results, then 110 after departure, 219 after rejoin and 218 after another withdrawal.

## Repository map

See the [integration notes](docs/unified-peer.md) and [acceptance ledger](docs/peer-ledger.md) for test coverage and pending reviews.

| Component                                               | Start here                                                                                      |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [Protocol](protocol/README.md)                          | Browser and host contracts, transport bindings, index pages and shared vectors                  |
| [Web reader](apps/web/)                                 | HTML template, JavaScript and compiled scanner. Build the standalone file with `npm run build`. |
| [Native host](apps/host/README.md)                      | Cargo workspace, scanner source, service files and license collection                           |
| [JavaScript SDK](packages/sdk-js/README.md)             | Native RTC reader with its own npm lock                                                         |
| [Independent browser reader](interop/browser/README.md) | Python and Node example, with a separate dependency lock                                        |

The [Rust room reader](interop/rust-reader/README.md) can also consume browser data. It uses a Node and Chrome transport adapter. The [portable exercises](protocol/README.md#volunteer-extensions-and-portable-checks) need no product implementation.

The root npm project builds the web app and runs the repository tests. The apps run independently of the SDK and reader examples. The host embeds the root HTML at compile time. [Export a component](CONTRIBUTING.md#export-a-component) without installing the full project.

## Build a reader

For browser-to-browser interoperability, start with the [direct reader protocol](protocol/browser-wire.md) and [WebRTC binding](protocol/browser-transport.md). The [standalone example](interop/browser/README.md) uses Python, Node and Chrome. It works without the Rust host or the SDK.

The [native RTC wire specification](protocol/host-wire.md) and [reader SDK](packages/sdk-js/README.md) cover signed discovery, search, retrieval and verification. See [signed index pages](protocol/index-pages.md) for the separate browser extension. All three page permissions start off.

## Build from source

Use Node.js 24 and npm. The repository includes the compiled WebAssembly scanner.

```sh
git clone https://github.com/GarfDev/OpenRead.git
cd OpenRead
npm ci --ignore-scripts
npm run check
```

`npm run check` runs Prettier, ESLint and the offline tests, then [scripts/build.mjs](scripts/build.mjs) bundles [apps/web/app.js](apps/web/app.js) into the `<!--bundle-->` slot in [apps/web/index.html](apps/web/index.html). Open [OpenRead.html](OpenRead.html) at the repository root in Chrome. The template alone has no app code. For static hosting, serve only `OpenRead.html` and map the site root to that file. For browser changes, run `npm run build` and include the rebuilt HTML with the source. The Rust binary embeds that exact file at compile time.

For the host, use stable Rust with edition 2024 support on Linux or macOS.

```sh
cargo test --workspace --locked --manifest-path apps/host/Cargo.toml
npm run test:host
npm run test:rtc
cargo build --release --locked --manifest-path apps/host/Cargo.toml
```

The [host integration test](tests/integration/host-test.mjs) starts loopback servers, changes a title during replication and stops a source mid-download. Set `OPENREAD_API_ONLY=1` for the HTTP-only part of `test:host`. The RTC test requires Chrome.

## Discovery

See [joining with an invitation](docs/usage.md#join-without-the-default-relays) and the [architecture review](docs/architecture-review.md). The [1.5 checklist](docs/acceptance-1.5.md) records the earlier baseline. See the [candidate notes](docs/1.6.0-rc.1.md) for the current scope.

**Browser ↔ Rust.** Run `./apps/host/target/release/openread-host --share ./public-books --p2p` with a dedicated directory of redistributable files. This makes the indexed files public even if the HTTP listener is on loopback. Both clients need v0.16.0 or later for search. With v0.16.1 on both ends, the standalone HTML also loads the catalog automatically over WebRTC. If the shared 32 MiB RTC metadata budget is exhausted, use search or add the HTTPS host to browse it in full.

[Browser signaling](apps/web/rtc-hosts.js) and [Rust signaling](apps/host/src/signaling.rs) use signed Nostr presence and encrypted SDP. The browser opens a reliable [data channel](apps/host/src/rtc.rs) and searches the host’s local SQLite index. The host sends up to 50 matches, then serves the selected manifest and verified pieces on demand. The browser uses the existing transfer scheduler and screening checks. [The Chrome test](tests/integration/rtc-test.mjs) runs with a private relay, STUN disabled and HTTP blocked. It interrupts a download and verifies the completed SHA-256.

### Browser rooms and HTTPS discovery

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/signaling.svg#still" />
  <img src="docs/signaling.svg" alt="Browser and native peers use Nostr for WebRTC setup. Hosts can separately publish signed HTTPS origins for catalog discovery." />
</picture>

**Browser.** [Trystero](apps/web/peer-network.js) joins room `community` under `openread-p2p-v3`. STUN supplies address candidates. ICE tests the path between browsers. A green signaling indicator does not guarantee a usable data path. A user-supplied TURN server can help with restrictive networks.

A browser starts with [selected neighbors](apps/web/neighbors.js). If a search misses, a download stalls or you choose **Search more**, it can connect to additional peers. Existing connections stay open. A first result can arrive before all sources or editions are known.

The [relay panel](apps/web/relay-panel.js) tracks WebSocket state separately from Nostr replies. An open socket gets a green dot. `EVENT` or `EOSE` confirms a read. An accepted `OK` confirms a write. Hover, focus or tap the network status to inspect the current connections.

**Rust.** [Discovery](apps/host/src/discovery.rs) listens for signed Nostr events by default. Only hosts configured with `--public-origin` announce an address. A receiver checks the signature and timestamp, then matches the signing key against the HTTPS catalog. Use `--no-discovery` for an isolated host. [Operator options](apps/host/README.md#neighbor-indexes)

## Search and group books

A record can display **The Orchard** while the download remains `scan-01.txt`. The optional `title` comes from the share form or [openread.json](apps/host/README.md#book-titles). Without it, the browser displays the filename stem. The original `name` determines file type, screening and download name. SHA-256 identifies the file bytes. Sources can disagree about a title or author. The details view shows provenance and keeps your local description. Two peers sharing identical bytes supply one download.

[editions.js](apps/web/editions.js) groups filtered results in the browser. For example, two scans of one edition and a translation can appear under one work with two edition headings and three downloads.

- **Work.** Match author and title after Unicode normalization. Set the same `originalTitle` on translations. Without an author, only records with the same valid ISBN can group together.
- **Edition.** Compare the canonical ISBN-13, language, publisher and publication year. Without ISBN, all three other fields must be present and match. Incomplete records stay separate.
- **File.** Each distinct digest keeps its filename, sources, verification and download action. A similar-title hint never combines works. OpenRead does not compare book text.

The browser automatically loads the full catalog from each configured web host. It filters loaded rows immediately and displays 100 groups per page. After 350 ms without typing, it sends a query of 3–192 characters to configured search hosts and volunteer peers in small batches. On a miss all eligible volunteers may see the query. Search coverage depends on the peers currently reachable.

### Browser volunteers

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/index.svg#still" />
  <img src="docs/index.svg" alt="The query orchard routes by orc to slot 43. A full substring check eliminates Orca and keeps The Orchard." />
</picture>

[peer-index.js](apps/web/peer-index.js) indexes overlapping three-character sequences from the title, original title, author, ISBN and filename, plus the exact digest. Each seeder assigns 64 slots to its connected volunteers using rendezvous hashing. Up to two volunteers hold each slot. A routing bitset helps the requester choose whom to ask.

In the legacy trigram index, a volunteer looking for `orchard` looks up `orc` and checks the entire query against each candidate. It answers from RAM. When the requester selects a result, [discovery.js](apps/web/discovery.js) asks the seeder for a temporary room ticket. The requester then connects directly to the seeder.

**Help peers search** starts on and controls the in-memory volunteer index. The [signed page extension](protocol/index-pages.md) has separate choices for publishing, caching and serving pages. All three start off. Neither index authorizes file sharing.

### Rust replicas

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/replicas.svg#still" />
  <img src="docs/replicas.svg" alt="A Rust host stages 126 listings across three pages and checks the revision before making the index searchable." />
</picture>

[Axum](apps/host/src/http.rs) serves the local catalog. [SQLite FTS5](apps/host/src/search.rs) indexes the filename separately from the title, original title, author and ISBN. Exact digests go straight to the book map.

[Replicas](apps/host/src/replicas.rs) import 50 summaries per page into temporary SQLite databases. A metadata edit changes `editionRevision`. Older clients can still verify `titleRevision` or the filename-based `revision`. A failed refresh removes that source. The host has no fixed peer or title count. Disk use and query work grow with the number of indexed libraries.

A search returns up to 50 local matches and five neighboring hosts per page. The browser contacts a suggested host only after the user saves its address. Index replicas hold listings. Operators can separately [pin individual files on disk](apps/host/README.md#durable-file-copies) to serve them after the origin goes offline.

The host can [limit combined HTTP and RTC book uploads](apps/host/README.md#shared-book-upload-rate). In the browser, use [Contribution limits](docs/usage.md#contribution-limits) in **Hosts** to cap session replica space, upload rate and daily file uploads. Only files you choose to share can use these allowances.

## Piece verification and recovery

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/transport.svg#still" />
  <img src="docs/transport.svg" alt="Piece zero passes. A bad hash on piece one excludes the WebRTC source. The browser retries just that piece over HTTP." />
</picture>

[swarm.js](apps/web/swarm.js) pins a manifest and schedules up to four different 256 KiB pieces at once, rarest first. WebRTC and [HTTP](apps/web/webseeds.js) implement the same `request(id, index, signal)` interface. A network error puts a source on cooldown for five seconds. A wrong length or hash excludes a direct source. For a temporary ticket the reader can request a new introduction, up to twice per transfer. Verified pieces stay available.

[storage.js](apps/web/storage.js) keeps the transfer token and manifest in session storage and verified pieces in IndexedDB. On a same-tab reload within 24 hours, the client rehashes surviving pieces. The [WebKit test](tests/integration/ipad.mjs) corrupts piece 0 and drops piece 4, then checks that only those two are requested again.

## Shared Rust scanner

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/screening.svg#still" />
  <img src="docs/screening.svg" alt="The UTF-8 filename Lá.pdf occupies seven bytes. The file begins at offset seven in the WebAssembly input buffer." />
</picture>

The browser checks the whole-file digest before saving or seeding. [screen.js](apps/web/screen.js) creates a fresh Wasm instance per file. For files over 20 MiB it transfers the buffer to a worker when available. The file limit is 250 MiB.

Call `reserve()` before creating the typed array because allocation can grow Wasm memory. Pass the UTF-8 filename length to `check()`. For `Lá.pdf`, JavaScript reports six UTF-16 units and the encoded name occupies seven bytes.

The native host calls the same [Rust checks](apps/host/screen/src/lib.rs) and can require [ClamAV](apps/host/README.md#clamav). Screening can miss malware. After changing the scanner, use [apps/host/screen/build.mjs](apps/host/screen/build.mjs) through the commands below at the repository root. Keep the default Cargo target directory (`apps/host/target`). Include both [apps/web/screen.generated.js](apps/web/screen.generated.js) and [OpenRead.html](OpenRead.html) with the change, then rebuild any native binaries.

```sh
rustup target add wasm32-unknown-unknown
npm run build:screen
npm run check
```

## Focused tests

Run from the repository root. Build the HTML before running UI tests. [Unit tests](tests/) import source modules directly. [Integration tests](tests/integration/) share [synthetic fixtures](tests/fixtures/). [Benchmarks](benchmarks/) run separately.

| Area               | Entry points                                                                                           | Test                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| UI and themes      | [index.html](apps/web/index.html), [app.js](apps/web/app.js), [catalog view](apps/web/catalog-view.js) | `npm run test:ui`                                                                   |
| Titles and filters | [library.js](apps/web/library.js), [catalog.js](apps/web/catalog.js)                                   | `node --test tests/catalog.test.mjs tests/library.test.mjs tests/editions.test.mjs` |
| Volunteer routing  | [peer-network.js](apps/web/peer-network.js), [peer-index.js](apps/web/peer-index.js)                   | `node --test tests/peer*.test.mjs`                                                  |
| Host search        | [webseeds.js](apps/web/webseeds.js), [replicas.rs](apps/host/src/replicas.rs)                          | `npm run test:host`                                                                 |
| Piece scheduler    | [swarm.js](apps/web/swarm.js)                                                                          | `node --test tests/swarm.test.mjs`                                                  |
| File checks        | [screen.js](apps/web/screen.js)                                                                        | `node --test tests/security.test.mjs`                                               |

See [Contributing](CONTRIBUTING.md) for network tests, tab suspension, iPad checks and benchmarks.

## License

[MIT](LICENSE) covers the code and documentation. Dependencies and third-party books retain their own terms.
