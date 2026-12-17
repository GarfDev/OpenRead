# Contributing to OpenRead

Keep changes focused. Describe the user-visible problem, test results, limitations and any changes to storage or wire compatibility. Include a regression test for scheduling, integrity or consent changes. Update PROTOCOL.md and change the room namespace for incompatible changes. Contributions are accepted under the [MIT license](LICENSE).

## Code boundaries

- Keep catalog queries and seed permissions in [catalog.js](catalog.js). A view can show a disabled button, but the upload path must check permission again after an asynchronous read.
- Give each transport a `request(id, index, signal)` method that resolves to bytes. Keep socket events, URLs and deadlines inside the adapter. Exercise reconnects with [a fake room](tests/peer-network.test.mjs) before testing on public relays.
- Route incoming and restored bytes through `acceptPiece()`. Only call `addVerified()` after the complete file passes screening. A matching hash alone cannot establish that a document is safe.
- Return typed failures from the transfer engine. Translate them at the UI boundary. Avoid branching on error text or rendering raw peer errors.
- Keep searches bounded in [discovery.js](discovery.js). Check volunteer consent at request time and restrict each introduction to the selected digest. Never forward a peer query to a configured HTTP host.
- In Rust, build the next catalog before taking the write lock. Release read locks before file I/O. Keep CLI parsing testable without a listening socket.

## Local verification

Use Node.js 24. Run `npm ci --ignore-scripts`, `npm run check`, and `npm audit --omit=dev`. Use `npx prettier --write .` for formatting. The offline test suite uses synthetic data. CI requires no secrets and does not connect to public P2P infrastructure.

## First-visit browser checks

After building, run `npm run test:ui` with Chrome installed. This offline check covers narrow screens, first use, byte-for-byte app sharing with a private fixture present, a simulated HTTPS link without query parameters or fragments, theme and language preferences, and byte-for-byte downloads for all 14 supported extensions and refusal of a disguised file.

## Large library test

Run `npm run test:large` with Chrome, Rust and a Unix shell. Add `OPENREAD_WEBKIT=1` for desktop WebKit. This local test generates 1,000 small books and a 250 MiB PDF fixture, starts a loopback host under a 64-descriptor limit, checks 21 pages and compares the downloaded digest. Allow space for a browser profile, checkpoints and a full download. No third-party books are needed.

## Optional real-network test

With desktop Chrome installed, run `npm run test:network` only if public Nostr and STUN access is acceptable. The test uses three separate Chrome processes on one host with a random test namespace. It uses synthetic bytes, tests automatic connection on startup, recovery from a simulated outage, integrity, filtering, reseeding and withdrawal, then delays one source to verify that an incomplete copy is never redistributed. The synthetic .mobi filename exercises filtering and binary transport only. A screenshot is saved as preview.png. Network availability affects this test.

Three additional opt-in checks use the same public relay and STUN services with randomly isolated test rooms and synthetic data.

- Run `npm exec -- playwright-core install firefox webkit` and then `npm run test:browsers` to download files from desktop Chrome to Playwright Firefox and WebKit, disconnect the seed for 35 seconds at four of five pieces, check the downloaded bytes and reopen both local copies. WebKit is an engine test and cannot establish how Safari behaves on an iPad.
- Run `npm run test:background` with desktop Chrome to interrupt a transfer at four pieces, hide and freeze the tab for 35 seconds, and verify recovery while both the seed and the downloader stay hidden. The test uses Puppeteer to allow real visibility changes and checks Chrome's freeze and resume events.

- Run `npm run test:ipad` with desktop Chrome and Playwright WebKit installed. This uses touch events, iPad Pro 11 and mini viewport sizes in both orientations, and a simulated HTTPS origin on the test machine. It interrupts a five-piece transfer after four pieces, damages one stored piece, reloads and verifies that only the two missing or damaged pieces are fetched. The browser engine is still desktop WebKit.

### Physical iPad

Use a trusted HTTPS copy of the built application in Safari. Keep a desktop source available and use an authorized file with a known SHA-256 digest. Check portrait and landscape, download to Files, switch apps during a transfer, return and reload the same tab. Compare the final digest, inspect which pieces were requested again, and repeat with sharing disabled. Record the actual iPadOS version and whether storage survived. [Apple’s WebDriver guide](https://developer.apple.com/documentation/safari-developer-tools/ios-enabling-webdriver) covers automation on a paired device.

For an independent-network check, use three devices on separate Internet connections. Share one authorized multi-piece file from A and B. Confirm two sources on C and compare the saved digest with the original. Repeat while withdrawing a source. Record browser versions, relay and peer counts, time, source counts, hash result and failures. Never publish IP addresses, live room identifiers, access tokens or personal books in test logs.

## Review checklist

- Keep inbound messages bounded and malformed inputs inert.
- Preserve explicit opt-in and withdrawal for all sharing paths.
- Avoid adding trackers, secrets, remote scripts or runtime dependencies without a documented need.
- Confirm keyboard and narrow-screen behavior. Include license notices in redistributable builds.
