# OpenRead

OpenRead is a peer-to-peer file transfer system for books. A browser can fetch different pieces of the same file from **WebRTC peers and read-only Rust hosts** in one download. Both paths use the same scheduler, integrity checks and recovery logic. The browser saves the original file without parsing or rendering it.

[Contributing](CONTRIBUTING.md) · [Wire protocol](PROTOCOL.md) · [Security](SECURITY.md) · [Host operations](host/README.md) · [User guide](docs/usage.md) · [Tiếng Việt](docs/vi.md) · [Releases](https://github.com/GarfDev/OpenRead/releases/latest)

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

The browser owns the catalog and decides which pieces to request. This keeps a browser-only swarm usable without an OpenRead backend. A Rust host adds an always-on source for operators who want to keep files available after closing a tab. It speaks a small HTTP API so it can run without a WebRTC stack or a browser process.

| Component               | Implementation                                              | Responsibility                                                                                                               |
| ----------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Browser client          | [JavaScript ES modules](app.js), [HTML and CSS](index.html) | Owns the DOM, peer sessions, local catalog and sharing consent.                                                              |
| Signaling and transport | [Trystero](package.json), Nostr, WebRTC DataChannels        | Nostr relays carry connection signals. Connected browsers exchange catalogs, availability and file bytes over WebRTC.        |
| Transfer engine         | [swarm.js](swarm.js), Web Crypto, typed arrays              | Validates manifests, picks scarce pieces, retries requests and verifies SHA-256.                                             |
| Recovery                | [storage.js](storage.js), IndexedDB, sessionStorage         | Stores complete files and partial bytes separately. The current tab retains the manifest, transfer token and sharing choice. |
| HTTP sources            | [webseeds.js](webseeds.js), Fetch, AbortController          | Polls trusted origins and exposes their books and piece requests to the same scheduler as WebRTC.                            |
| Native host             | [Rust 2024](host/Cargo.toml), Tokio, Axum, Serde, sha2      | Indexes a directory and serves manifests, pieces and the embedded web app on Linux and macOS.                                |

[build.mjs](build.mjs) bundles `app.js` with esbuild and inlines it into `index.html`. The resulting **[OpenRead.html](OpenRead.html) is a tracked build artifact**. Edit the sources and rebuild it before committing. The Rust binary embeds that exact file with `include_str!`, so rebuild the HTML before compiling the host when changing both.

### One file policy for two runtimes

[openread-screen](host/screen/src/lib.rs) runs natively on the host and as WebAssembly in the browser through [screen.js](screen.js). The same code checks names, file signatures and selected active content. ZIP-based books have limits on entries, inflated bytes and compression ratios. The checker never writes archive entries to disk. Read the [limitations](SECURITY.md#file-screening) before extending a format.

The browser screens local uploads, completed downloads and previously saved files. It sends no file data to an external scanning service. The host can additionally require [local ClamAV scanning](host/README.md#clamav). The public protocol carries no trusted assertion that another peer ran these checks.

## Trace a download

![Two WebRTC peers supply different pieces of a book. The browser verifies the download and can share verified pieces with another peer after opt-in.](docs/flow.svg)

1. **Discover sources.** In [app.js](app.js), `connect()` joins the Trystero room and `listen()` handles `catalog`, `have` and `piece` messages. In parallel, `syncHosts()` adds HTTP sources for the page origin and manually configured hosts. Both paths update the same `peers` map. There is no global catalog.
2. **Pin the manifest.** [swarm.js](swarm.js) identifies a file by the SHA-256 of its raw bytes. `providers()` requires the same file size and ordered piece hashes. Two filenames can refer to one file. Two conflicting manifests cannot supply the same transfer.
3. **Schedule requests.** `receive()` calls `pickPiece()` to keep up to four distinct 256 KiB pieces in flight, rarest first. The request callback in `download()` dispatches each request to a WebRTC peer or an HTTP host. A transport failure puts the source on cooldown. Invalid bytes exclude it for the rest of the transfer.
4. **Verify and resume.** Each piece must pass length and hash checks. On a same-tab reload, `restoreCheckpoint()` rechecks saved bytes. The final digest and content checks must both pass before saving or seeding. Opt-in applies only to a complete copy.

For compatibility with older senders, the scheduler still accepts partial sources. In an availability mask, each bit represents a piece in file order and `1` means the peer can send it. A peer with mask `101` and another with `011` can finish a three-piece book after the original seed disconnects. Pieces 0 and 1 each have one source, so the scheduler prioritizes them over piece 2. If both peers only have `101`, the transfer waits for piece 1. See the [partial-copy and source-loss tests](tests/swarm.test.mjs).

### Network boundaries

- **Browser peers** use [OpenRead protocol v3](PROTOCOL.md). STUN helps discover routes. There is no TURN fallback, so some NAT or firewall combinations prevent a direct connection. Suspended tabs can stop sending data.
- **Rust hosts** implement the [web seed API v1](PROTOCOL.md#optional-web-seed-protocol-v1). A host runs without a browser and never joins the public room. Clients accept HTTPS origins or loopback HTTP and ignore peer-supplied URLs. The API is read-only and unauthenticated.
- **Integrity** means the bytes match a pinned manifest. It does not authenticate the publisher. Treat filenames, metadata and documents as untrusted. See the [security model](SECURITY.md).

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

[host/src/library.rs](host/src/library.rs) handles scanning, file identity and piece reads. [host/src/main.rs](host/src/main.rs) defines the routes, conditional catalog responses and concurrency limits. Changes to either side of the HTTP contract should also exercise [host-test.mjs](host-test.mjs).

## Changing file checks

Run `rustup target add wasm32-unknown-unknown`, then `npm run build:screen` and `npm run check` from the repository root. Check in both `screen.generated.js` and `OpenRead.html` along with the Rust change. The module includes the dependency licenses. Use [synthetic security fixtures](tests/security.test.mjs) and run `npm run test:host` for the browser-to-host boundary. Keep the browser format list in sync with the Rust policy.

## Where to contribute

| Change                               | Start here                                                                                           | Verify with                                                        |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Scheduling, integrity or source loss | [swarm.js](swarm.js)                                                                                 | `node --test tests/swarm.test.mjs`                                 |
| Formats, genres or publication dates | [library.js](library.js), [swarm.js](swarm.js), [host file filters](host/src/library.rs)             | `npm test` and `npm run test:ui`                                   |
| UI, language or theme                | [index.html](index.html), [labels.js](labels.js), [preferences.js](preferences.js), [app.js](app.js) | `npm run build` then `npm run test:ui`                             |
| Host discovery or failover           | [webseeds.js](webseeds.js), [app.js](app.js)                                                         | `npm test` and `npm run test:host`                                 |
| Reload recovery or tab suspension    | [storage.js](storage.js), [app.js](app.js)                                                           | [Opt-in browser tests](CONTRIBUTING.md#optional-real-network-test) |

The UI suite uses desktop Chrome. The optional network suites contact public infrastructure and cover WebRTC, browser suspension and WebKit emulation. Physical iPad Safari remains [a separate device check](CONTRIBUTING.md#physical-ipad).

Current limits are one active download per tab, 20 MiB per file, 50 complete books per tab or host, and 10 participants per WebRTC room. The browser allocates a buffer for the whole file. Consider memory use and protocol compatibility before raising these limits.

Before opening a PR, run `npm run check` and review the generated HTML diff. Include a regression test for behavior changes. Document wire changes in [PROTOCOL.md](PROTOCOL.md) and change the room namespace for incompatible peer messages. See [CONTRIBUTING.md](CONTRIBUTING.md) for the full checklist.

## License

[MIT](LICENSE) covers the code, documentation and included sample stories. Bundled dependencies retain their license notices. Rights to third-party books remain with their respective owners.
