# Local transfer budgets and separate rendezvous

Applies to product `5595a3f`, process trial `4b98e6b` and [offline worksheet](peer-trials.md#offline-worksheet) `dfdeb96`. Read alongside the [45-item ledger](peer-ledger.md). These measurements use synthetic data on one macOS machine. The application, protocol versions, discovery defaults and existing permissions remain compatible. This is a local integration build.

## Reproduce from a clean export

Use an empty working directory, cached locked dependencies, Node 24, Rust, Chrome and Playwright WebKit. Run the browser and native network tests inside a loopback-only sandbox. The included macOS profile is applied to each command and its children. It makes no system network changes. If the sandbox or prerequisites are missing, leave these runs pending.

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
npm run check
export CARGO_TARGET_DIR="$PWD/apps/host/target"
cargo build --manifest-path apps/host/Cargo.toml --workspace --offline --locked -j2
cargo fmt --manifest-path apps/host/Cargo.toml --all -- --check
cargo clippy --manifest-path apps/host/Cargo.toml --workspace --all-targets --offline --locked -j2 -- -D warnings
export OPENREAD_HOST="$CARGO_TARGET_DIR/debug/openread-host"
sb="$PWD/tests/fixtures/loopback.sb"
sandbox-exec -f "$sb" "$(command -v cargo)" test --manifest-path apps/host/Cargo.toml --workspace --offline --locked -j2
sandbox-exec -f "$sb" "$(command -v node)" tests/integration/islands-test.mjs
sandbox-exec -f "$sb" "$(command -v node)" tests/integration/contribution-test.mjs
sandbox-exec -f "$sb" "$(command -v node)" tests/integration/ipad.mjs
sandbox-exec -f "$sb" "$(command -v node)" interop/browser/publisher-test.mjs OpenRead.html --paired
OPENREAD_API_ONLY=1 sandbox-exec -f "$sb" "$(command -v node)" tests/integration/host-test.mjs
```

Use only a fresh export for this recipe. Do not rebuild or reuse an active study directory. No endurance command, external trial or operator bootstrap is part of this run.

## Application bounds

| Area                        | Enforced work                                                                                                                                                                                                   | Recovery or limitation                                                                                                                                                                                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web upload                  | Per tab, direct and ticket traffic share 8 reservations through file reads, 2 while conserving. Each payload is at most 256 KiB.                                                                                | A full window declines work before charging. Existing reads finish. Later attempts can use freed slots. A transport may retain already returned buffers.                                                   |
| Web download                | One foreground transfer with 4 outstanding requests including checkpoint writes, 2 while conserving. Up to 1 MiB or 512 KiB of chunk payload in that window.                                                    | A 5 s checkpoint timeout warns once and stops new checkpoints for that transfer. A late database open skips the write. A transaction already submitted can still finish. Reload can lose unsaved progress. |
| Local storage               | One active resume token per tab. At most 1,000 distinct pieces for a 250 MiB book. Restore in groups of 16. Abandoned rows are pruned on a later restore after 24 hours.                                        | The full book buffer, IndexedDB overhead, other tabs and the user's personal saved books are outside the transfer window. No automatic deletion of personal books.                                         |
| Contributions               | Opt-in limits apply per storage area. Space 1–64 MiB, rate 256 KiB/s–64 MiB/s with a one-piece burst, daily 1 MiB–1 TiB UTC. Existing permissions still apply.                                                  | The counter measures reserved upload payload. A canceled reservation can count. Signaling, framing and browser traffic are separate.                                                                       |
| Web caches and CPU          | Two automatic native catalog syncs share a 32 MiB budget. Signed pages have up to 5 entries each, 32 pages or 16 in reduced mode. A reduced room allows 24 requests and 32 verification units per second.       | Capacity limits can omit entries. A cache hit or a valid signature cannot prove a title, author, rights or live availability.                                                                              |
| Native pieces               | The same 32 permits bound HTTP and RTC reads. Each permit follows the original buffer until its last reference drops. 32 full pieces hold 8 MiB of payload.                                                     | HTTP returns 503 on saturation. RTC returns unavailable. Transport copies and allocator overhead are separate.                                                                                             |
| Native catalog              | Up to 4 active NDJSON streams per host, each serializing one page of at most 50 summaries before yielding. A fifth gets 503. Four local searches can run together.                                              | Drop or exhaust the response to release the stream permit. Each stream can retain a catalog snapshot. Cooperative yield gives the executor a scheduling point.                                             |
| Native storage and pressure | Pinned copies require an explicit directory and byte quota. Interrupted files count. Neighbor SQLite indexes share a 512 MiB page pool. Local FTS checks pressure at start, every 4,096 rows and before commit. | The local FTS snapshot has a separate memory cost. Under pressure, text search can be unavailable until a healthy rescan. Exact digest access and withdrawals continue.                                    |

These are application work and payload limits. There is no hard whole-device CPU, RSS, disk or link cap. A slot count does not offer fairness or guarantee a per-second rate. Idle admission uses no read slots. Slow storage trades throughput for bounded outstanding work. The previous matched p95 figures in the ledger remain historical.

At `7567c47` the delayed-read fixture admitted a third read after the low-resource transition. The paused-checkpoint fixture had already started four requests with two writes held. The new cases hold at two, restore eight upload slots and four download slots when allowed, and recover after a failure. The native test holds 32 full responses across clones, observes the 33rd refusal and releases slots through normal completion and drop. A 51-title stream yields between pages. Pressure and timeout tests inject device signals and delays. The WebKit tablet emulation restored three valid pieces, downloaded only the damaged and missing pieces, and left sharing off. The paired run obtained two pieces from the web volunteer and one from Rust, then all three from Rust after web withdrawal. Both complete files matched SHA-256.

## Independent process trial

Each of four child processes owns a loopback WebSocket listener, subscriptions and event history. Parent IPC controls availability and collects counters. No process forwards events to another rendezvous. Chrome uses private contacts entered via the invite screen, fresh profiles, fake media, no external ICE servers and no public fallback. A willing browser bridges availability by holding a verified, explicitly approved session replica. The test uses no native seed or service.

| Step in the final run                                               | Observation                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Original source closes and A exits with status 0                    | A new profile knows only B and C. C is unavailable. Query to enabled result took 791 ms. New profile launch through download and digest verification took 1,636 ms.                                                                                                                                                  |
| Second source shares the same file and one unique listing           | Reader sees two and one. The fixture checks a signed positive 20747 lease for the unique listing.                                                                                                                                                                                                                    |
| Reader disconnects and the second source withdraws both files       | The connected observer saw two sources fall to one and the unique title fall to zero in 175 ms from starting the UI actions.                                                                                                                                                                                         |
| B closes its connections and C becomes available with empty history | A fresh D-only reader had no connected channel or available result after 10,019 ms.                                                                                                                                                                                                                                  |
| Reader rejoins after 66,002 ms offline                              | The signed 60 s lease was already 13,359 ms past expiry at observation. One source was visible after 397 ms. After removing the reader's synthetic private copy, a fresh download matched all 660,000 bytes by SHA-256 after 1,022 ms from rejoin. The unique source stayed absent at a follow-up check 1.2 s later. |

Two verified downloads in two reachable attempts, zero in one isolated control. These are individual observations. Offline teardown itself clears connections. The result does not isolate TTL as the cause of removal, establish universal convergence, or demonstrate separate human operators. Headless Chrome stayed visible without emitting the requested lifecycle events in a diagnostic run. The final test delivers synthetic freeze, resume and connection-change events to the application. Browser-context offline and online transitions, endpoint replacement, elapsed time and WebRTC transfers are real within loopback. Physical sleep and switching carrier networks remain untested.

Local logs and checksums are under `release/openread-v1-evidence/unified-peer/owner/islands/`. They stay outside the portable export. The final HTML SHA-256 is `4d8dcf355f0bde2ff88f8768a4f873dd600dd61ac24531b535c840f4470efac2`.
