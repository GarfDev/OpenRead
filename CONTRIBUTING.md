# Contributing to OpenRead

Describe the problem, tests, limitations and any storage or wire changes in your PR. Add regression tests for scheduling, integrity and sharing consent. Update [PROTOCOL.md](PROTOCOL.md) for wire changes and switch room namespaces for incompatible messages. Contributions use the [MIT license](LICENSE).

## Code boundaries

- Keep catalog queries and seed permissions in [catalog.js](apps/web/catalog.js). A view can show a disabled button, but the upload path must check permission again after an asynchronous read.
- Give each transport a `request(id, index, signal)` method that resolves to bytes. Keep socket events, URLs and deadlines inside the adapter. Exercise reconnects with [a fake room](tests/peer-network.test.mjs) before using the isolated browser fixtures.
- Route incoming and restored bytes through `acceptPiece()`. Only call `addVerified()` after the complete file passes screening. A matching hash alone cannot establish that a document is safe.
- Return typed failures from the transfer engine. Translate them at the UI boundary. Avoid branching on error text or rendering raw peer errors.
- Keep searches bounded in [discovery.js](apps/web/discovery.js). Respect the saved volunteer setting at request time and restrict each introduction to the selected digest. Never forward a peer query to a configured HTTP host.
- In Rust, build the next catalog before taking the write lock. Release read locks before file I/O. Keep CLI parsing testable without a listening socket.

## Local verification

Run commands from the repository root with Node.js 24. Install with `npm ci --ignore-scripts`. Run `npm run check` for formatting, lint, offline unit tests and the browser build. Use `npm audit --omit=dev --audit-level=high` in an environment with registry access. Format only the files you touched.

Edit [the template](apps/web/index.html) and [browser modules](apps/web/), then run `npm run build` and open [OpenRead.html](OpenRead.html). Follow the [scanner rebuild steps](README.md#shared-rust-scanner) for Rust screening changes. The UI suite reads the existing HTML. Keep [unit tests](tests/), [integration scripts](tests/integration/) and [fixtures](tests/fixtures/) separate. Run Chrome tests with desktop Chrome installed.

| Command                                                                                                      | What it checks                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run test:ui`                                                                                            | Chrome at 320 px, clean library, filters and sorting, keyboard, edition comparison, retry, withdrawal, exports and 14 formats                                       |
| `npm run test:host`                                                                                          | Local Rust peers, six catalogs, title 2,051, withdrawal, paged hints and Chrome failover. Set `OPENREAD_API_ONLY=1` to skip Chrome.                                 |
| `npm run test:large`                                                                                         | Chrome downloads a 250 MiB fixture from 1,001 books across 21 pages with a 64-descriptor limit. Requires Rust and a Unix shell. Add `OPENREAD_WEBKIT=1` for WebKit. |
| `node benchmarks/search-benchmark.mjs`                                                                       | Chrome input-to-layout latency with synthetic catalogs                                                                                                              |
| `cargo test --release --locked --manifest-path apps/host/Cargo.toml million_titles -- --ignored --nocapture` | SQLite index build and search time for one million synthetic titles                                                                                                 |
| `npm run test:repair`                                                                                        | Browser replica recovery, quota, withdrawal, durable host restart and approved fallback                                                                             |
| `npm run test:text`                                                                                          | Chrome and a Rust host negotiate text search over a private WebRTC connection                                                                                       |
| `node benchmarks/text-benchmark.mjs 100000`                                                                  | Simulate one reader's two-hop search with a roster of 100,000 IDs                                                                                                   |
| `node tests/integration/discovery-test.mjs`                                                                  | Two-hop search with isolated signaling, direct transfer and opt-out                                                                                                 |
| `npm run test:rotation`                                                                                      | A late Rust source through relay presence and peer exchange                                                                                                         |
| `npm run test:turn`                                                                                          | Optional private TURN with Chrome and a loopback relay. Requires the locked Rust dependencies in the local Cargo cache.                                             |

## Browser network tests on one machine

These tests use synthetic data, [loopback signaling](tests/fixtures/private-relay.mjs) and WebRTC with the public ICE servers removed. A successful local transfer cannot establish NAT traversal or WAN performance. Use separate test profiles and keep external traffic blocked. Install Chrome and run `npm exec -- playwright-core install firefox webkit` for the additional engines. If the operating system blocks browser startup inside a sandbox, record that limitation separately from failures after page load.

| Command                   | What it checks                                                                                                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run test:sparse`     | Compare established browser connections with a complete mesh, search outside the initial neighborhood, verify a transfer during churn and rejoin through an approved rendezvous. |
| `npm run test:network`    | Three Chrome processes on one machine, reconnects, filtering, two-source downloads, reseeding, withdrawal and refusal to seed incomplete files                                   |
| `npm run test:browsers`   | Chrome to Firefox and WebKit with a 35-second source outage after four of five pieces                                                                                            |
| `npm run test:background` | Chrome freezes a hidden tab for 35 seconds, resumes the transfer and checks for repeated piece requests                                                                          |
| `npm run test:ipad`       | Desktop WebKit emulates iPad Pro and mini touch layouts and reloads a damaged checkpoint. Only missing and corrupt pieces should transfer again.                                 |

Run `npm run test:sparse -- --digest` to observe signed hints and a direct connection outside the initial neighborhood. Run `npm run test:sparse -- --more` to exercise **Search more** after a direct match. The second source declines introductions, so the reader must negotiate a new direct channel.

### Physical iPad

Use a trusted HTTPS copy of the built application in Safari. Keep a desktop source available and use an authorized file with a known SHA-256 digest. Check portrait and landscape, download to Files, switch apps during a transfer, return and reload the same tab. Compare the final digest, inspect which pieces were requested again, and repeat with sharing disabled. Record the actual iPadOS version and whether storage survived. [Apple’s WebDriver guide](https://developer.apple.com/documentation/safari-developer-tools/ios-enabling-webdriver) covers automation on a paired device.

For an independent-network check, use three devices on separate Internet connections. Share one authorized multi-piece file from A and B. Confirm two sources on C and compare the saved digest with the original. Repeat while withdrawing a source. Record browser versions, relay and peer counts, time, source counts, hash result and failures. Never publish IP addresses, live room identifiers, access tokens or personal books in test logs.

## Verify a download

Download `SHA256SUMS` and your file from the **same** [release](https://github.com/GarfDev/OpenRead/releases). In the download directory, substitute the exact archive name for `OpenRead.html` when checking a host. Stop if the entry is missing, duplicated or mismatched. A checksum from the same site detects corruption but cannot authenticate a compromised release.

```sh
file=OpenRead.html
expected=$(awk -v f="$file" '$2 == f {print $1}' SHA256SUMS)
actual=$(shasum -a 256 "$file") && test "${actual%% *}" = "$expected" && echo "Verified $file"
```

On Linux, `sha256sum "$file"` also works in place of `shasum -a 256 "$file"`.

## Release review

Use one immutable revision for the standalone HTML and all four [native packages](.github/workflows/host.yml). After `npm run check`, `git diff --exit-code -- OpenRead.html` checks the tracked bundle. On each native runner, build with the [host instructions](apps/host/README.md#build-from-source) and generate notices with `(cd apps/host && node notices.mjs)` using that build's dependencies. Verify the extracted executable, notices and service templates on the matching platform.

The release owner collects only the five reviewed files in a clean staging directory. Run these commands there and compare the resulting digests with the independent review before distribution. Keep source archives, caches and local settings out of the packages.

```sh
shasum -a 256 OpenRead.html openread-host-linux-arm64.tar.gz openread-host-linux-x86_64.tar.gz openread-host-macos-arm64.tar.gz openread-host-macos-x86_64.tar.gz > SHA256SUMS &&
  shasum -a 256 -c SHA256SUMS
```

## Review checklist

- Keep inbound messages bounded and malformed inputs inert.
- Preserve explicit opt-in and withdrawal for all sharing paths.
- Avoid adding trackers, secrets, remote scripts or runtime dependencies without a documented need.
- Confirm keyboard and narrow-screen behavior. Include license notices in redistributable builds.

## Export a component

Run **one** command at the repository root. Each archive uses a single committed revision and includes the license. Keep the paths inside the archive so conformance tests can read the canonical examples under `protocol/vectors/`.

```sh
git archive --format=zip -o openread-protocol.zip HEAD LICENSE protocol
git archive --format=zip -o openread-sdk-js.zip HEAD LICENSE protocol packages/sdk-js
git archive --format=zip -o openread-browser-reader.zip HEAD LICENSE protocol interop/browser
git archive --format=zip -o openread-rust-reader.zip HEAD LICENSE protocol interop/browser interop/rust-reader
```

See [proposal review](protocol/process.md) before extending a profile. The [specifications](protocol/README.md) need no build. The [SDK](packages/sdk-js/README.md) and [independent reader](interop/browser/README.md) have separate npm locks. Run their offline checks from an extracted copy. The SDK's optional host example needs a test binary and its loopback adapter. The browser demonstration takes the standalone publisher HTML as a separate argument. Keep integration tests in a loopback-only environment.

Use `npm run test:browser-wire` for offline browser vectors and `npm test` for application and native SDK tests in the full checkout. Keep the root npm dependencies compatible with the isolated locks. Cargo writes to `apps/host/target/`. Existing `host/target/` trees remain ignored and may contain registered worktrees. Leave them in place.
