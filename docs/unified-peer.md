# Unified peer acceptance

Local integration after [1.5](acceptance-1.5.md). No release or version change. A browser volunteer and a host volunteer are equal participants. Being present, stable or fast never grants extra authority. The protocol does not require any particular operator. Discovery still requires a shared approved rendezvous or a reachable existing path. Operators may choose different transport bindings.

## Seven work areas

| Area                                         | State                      | Observable check                                                                                                                                                                                                   |
| -------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Shared application protocol               | Complete for direct lookup | [UPP 1](../protocol/unified.md), numeric offer, explicit operation selection, existing room v3 and native RTC v1. A reader can opt in without publishing.                                                          |
| 2. Autonomous discovery                      | Partial                    | Room recovery after sleep or route change coalesces events, preserves a healthy route and honors Off. Check delayed joins, departure, no route and private scope below.                                            |
| 3. Search and index custody                  | Partial                    | Direct normalized lookup works on both bindings. Measure coverage and confirm consent, handoff, repair, changes and removal after reconnection.                                                                    |
| 4. Availability                              | Partial                    | Exercise separately approved copies, rare books, departure, rejoin and no remaining source. Keeping personal content must not imply sharing.                                                                       |
| 5. Resource efficiency                       | Pending matched replay     | Compare the same reader windows with 1.5. Keep all delays, additional negotiations, misses and the disconnected control visible.                                                                                   |
| 6. Interoperability                          | Partial                    | The same detached Python application and two Chrome transports read from both implementations. Native SDK and old bindings remain usable. Rust reading and unaffiliated implementations require separate evidence. |
| 7. Independent validation and field evidence | Pending                    | Earlier stopped reviews remain stopped. No sign-off, release, external pilot, long-running deployment or service change. CommunityTURN stays separate.                                                             |

## Reproduce locally

Use a clean tracked export with Node 24, Python 3, the locked Cargo toolchain and populated local caches. Install dependencies offline. Run every browser or socket test inside a loopback-only OS sandbox with a disposable browser profile. These commands create synthetic libraries only.

```sh
npm ci --offline --no-audit --no-fund --ignore-scripts
npm run check
npm run test:browser-wire
cargo build --manifest-path apps/host/Cargo.toml --locked --offline
cargo test --manifest-path apps/host/Cargo.toml --workspace --locked --offline
node packages/sdk-js/build-loopback.mjs
node packages/sdk-js/example.mjs
node interop/browser/publisher-test.mjs OpenRead.html
node interop/browser/publisher-test.mjs --native
node tests/integration/rtc-text-test.mjs
node tests/integration/independent.mjs
node tests/integration/replica-test.mjs
node benchmarks/text-benchmark.mjs 100000
node tests/integration/autonomous-test.mjs --full --compact
```

Use [component exports](../CONTRIBUTING.md#export-a-component) to run the reader separately. Pass an older standalone file with EXPECT_LOOKUP=find, or set OPENREAD_HOST to the matching local executable with EXPECT_LOOKUP=search2. For mixed Chrome sessions place the original 1.0.1 HTML in the isolated export as OpenRead-1.0.1.html and use `node tests/integration/autonomous-test.mjs --mixed`.

The compact 100 → 50 layout matches the earlier 1.5 measurement. Only 49 departing auxiliary participants share four contexts at distinct origins. The original source and 50 remaining participants have individual contexts. Preserve the 36% free-memory floor. The 50 include two replicas, one Off, 46 reachable readers and one isolated reader. Count WS including upgrade plus measured UDP from invitation approval through SHA verification or timeout, minus one payload per successful download. Use nearest-rank p95 and include failed lookups. Track reader control ≤32,768 B, search <2,000 ms and ≥95% verified among reachable readers. Report all attempts separately. A successful process exit alone does not establish the latency or traffic targets.

## Local receipts

At `3c0d605` the same reader verified 524,325 bytes (262,144 + 262,144 + 37) from each of six isolated sources in separate runs. SHA-256 `171929fc88d817ab5cdbecbfdbb3545d2575b33144c1cec0afaf9c3bb28e0656`. Each run matched “Vườn độc lập” by unaccented words and ISBN-13, then observed removal and refusals for both manifest and piece. Current sources selected lookup. The 1.0.1 and 1.5 browser sources selected find and both older native builds selected search2. The 1.5 host was a local build. The 1.0.1 host was the cached release binary. The JS SDK checked a separate 570,000-byte file with native withdrawal. The web app used lookup with a withheld host catalog and verified 598,000 bytes. All are local implementation evidence.

## External study plan only

Before any future trial obtain separate authorization for each operator, device, network, retention period and resource budget. Use a separately written client built from the public documents and vectors alone. Run matched synthetic catalogs on consenting browser and host volunteers. Rotate which participant leaves, disconnect a rendezvous, suspend and resume a physical device, revoke a listing and measure convergence when partitions heal. Record anonymous per-run counts, setup time, verified successes, no-route attempts, missed withdrawals, idle and active bytes and CPU. Track resource ceilings and withdrawals over 30 days. Stop on lost consent, budget exhaustion or unexpected traffic. A count of keys or isolated sessions cannot establish administrative independence.
