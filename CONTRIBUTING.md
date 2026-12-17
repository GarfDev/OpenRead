# Contributing to OpenRead

Describe the problem, tests, limitations and any storage or wire changes in your PR. Add regression tests for scheduling, integrity and sharing consent. Update [PROTOCOL.md](PROTOCOL.md) for wire changes and switch room namespaces for incompatible messages. Contributions use the [MIT license](LICENSE).

## Code boundaries

- Keep catalog queries and seed permissions in [catalog.js](catalog.js). A view can show a disabled button, but the upload path must check permission again after an asynchronous read.
- Give each transport a `request(id, index, signal)` method that resolves to bytes. Keep socket events, URLs and deadlines inside the adapter. Exercise reconnects with [a fake room](tests/peer-network.test.mjs) before testing on public relays.
- Route incoming and restored bytes through `acceptPiece()`. Only call `addVerified()` after the complete file passes screening. A matching hash alone cannot establish that a document is safe.
- Return typed failures from the transfer engine. Translate them at the UI boundary. Avoid branching on error text or rendering raw peer errors.
- Keep searches bounded in [discovery.js](discovery.js). Respect the saved volunteer setting at request time and restrict each introduction to the selected digest. Never forward a peer query to a configured HTTP host.
- In Rust, build the next catalog before taking the write lock. Release read locks before file I/O. Keep CLI parsing testable without a listening socket.

## Local verification

With Node.js 24, run `npm ci --ignore-scripts`, `npm run check` and `npm audit --omit=dev`. Use `npx prettier --write .` for formatting. The unit tests use synthetic data and stay offline.

| Command                                                                                                 | What it checks                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run test:ui`                                                                                       | Chrome layout at 320 px, language and theme, clean app exports, invitation URLs, 14 file types and a disguised file                                                 |
| `npm run test:host`                                                                                     | Two local Rust hosts, catalog updates, withdrawal and Chrome failover. Set `OPENREAD_API_ONLY=1` to skip Chrome.                                                    |
| `npm run test:large`                                                                                    | Chrome downloads a 250 MiB fixture from 1,001 books across 21 pages with a 64-descriptor limit. Requires Rust and a Unix shell. Add `OPENREAD_WEBKIT=1` for WebKit. |
| `node search-benchmark.mjs`                                                                             | Chrome input-to-layout latency with synthetic catalogs                                                                                                              |
| `cargo test --release --locked --manifest-path host/Cargo.toml million_titles -- --ignored --nocapture` | SQLite index build and search time for one million synthetic titles                                                                                                 |

## Optional real-network test

These tests use synthetic data in randomly named rooms. They contact public Nostr relays and STUN servers, which may see your IP. Install Chrome and run `npm exec -- playwright-core install firefox webkit` for the additional engines.

| Command                   | What it checks                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run test:network`    | Three Chrome processes on one machine, reconnects, filtering, two-source downloads, reseeding, withdrawal and refusal to seed incomplete files   |
| `node discovery-test.mjs` | Two-hop search, default participation, direct transfer and opt-out                                                                               |
| `npm run test:browsers`   | Chrome to Firefox and WebKit with a 35-second source outage after four of five pieces                                                            |
| `npm run test:background` | Chrome freezes a hidden tab for 35 seconds, resumes the transfer and checks for repeated piece requests                                          |
| `npm run test:ipad`       | Desktop WebKit emulates iPad Pro and mini touch layouts and reloads a damaged checkpoint. Only missing and corrupt pieces should transfer again. |

### Physical iPad

Use a trusted HTTPS copy of the built application in Safari. Keep a desktop source available and use an authorized file with a known SHA-256 digest. Check portrait and landscape, download to Files, switch apps during a transfer, return and reload the same tab. Compare the final digest, inspect which pieces were requested again, and repeat with sharing disabled. Record the actual iPadOS version and whether storage survived. [Apple’s WebDriver guide](https://developer.apple.com/documentation/safari-developer-tools/ios-enabling-webdriver) covers automation on a paired device.

For an independent-network check, use three devices on separate Internet connections. Share one authorized multi-piece file from A and B. Confirm two sources on C and compare the saved digest with the original. Repeat while withdrawing a source. Record browser versions, relay and peer counts, time, source counts, hash result and failures. Never publish IP addresses, live room identifiers, access tokens or personal books in test logs.

## Review checklist

- Keep inbound messages bounded and malformed inputs inert.
- Preserve explicit opt-in and withdrawal for all sharing paths.
- Avoid adding trackers, secrets, remote scripts or runtime dependencies without a documented need.
- Confirm keyboard and narrow-screen behavior. Include license notices in redistributable builds.
