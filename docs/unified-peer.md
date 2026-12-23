# Unified peer acceptance

[Source candidate v1.6.0-rc.1](1.6.0-rc.1.md) follows the [1.5 baseline](acceptance-1.5.md). Stable distribution remains at v1.0.1. A browser volunteer and a host volunteer are equal participants. Being present, stable or fast never grants extra authority. The protocol does not require any particular operator. Discovery still requires a shared approved rendezvous or a reachable existing path. Operators may choose different transport bindings.

See the [signed handoff](peer-handoff.md) and [mixed-source baseline](peer-parity.md) for the current build and the [45-item ledger](peer-ledger.md) for the prior ten checks, current evidence, revision and next step per item. [Trial kit](peer-trials.md) describes local reproduction, resource limits and the separate field plan.

## Seven work areas

| Area                                      | Local result                                                                            | Still open                                                                                                               |
| ----------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Shared application protocol               | [UPP 1](../protocol/unified.md), direct lookup over existing room v3 and native RTC v1  | Roles outside negotiated capabilities remain unavailable.                                                                |
| Autonomous discovery                      | Signed response pacing, delayed join through another approved relay, wake recovery, Off | No route exists when no authorized rendezvous or peer remains. Physical sleep and network migration await a field trial. |
| Search and index custody                  | Weighted shards, handoff, reordered delta repair, five-language fixture                 | Cross-network convergence and distributed load at million-title scale                                                    |
| Availability                              | Rare-first repair, demand and resource changes, verified copies, revocation             | Distinct devices and operator diversity                                                                                  |
| Resource efficiency                       | Matched browser and simulator comparisons below                                         | Legacy traffic, tail variance, WAN and hardware budgets                                                                  |
| Interoperability                          | Python, JS SDK, Rust reader, three sources and a separate signed-page mirror            | Outside authorship and multi-device replication                                                                          |
| Independent validation and field evidence | Local synthetic checks only                                                             | Prior stopped reviews stay stopped. No approval, release, external pilot or 30-day result.                               |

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
node tests/integration/leaderless-test.mjs --approved
node tests/integration/discovery-rotation.mjs
ROTATION_EXCHANGE=1 node tests/integration/discovery-rotation.mjs
node benchmarks/replica-churn.mjs
node benchmarks/index-coverage.mjs 5000
cargo test --manifest-path apps/host/Cargo.toml --offline --locked multilingual_catalogs -- --ignored --nocapture
node tests/integration/autonomous-test.mjs --full --compact --heal > cold.log
node tests/integration/autonomous-test.mjs --full --compact --loss=70 --heal > loss70.log
node tests/integration/autonomous-test.mjs --full --compact --loss=90 --staggered --heal > loss90.log
node benchmarks/reader-report.mjs cold.log loss70.log loss90.log
```

Use [component exports](../CONTRIBUTING.md#export-a-component) to run the reader separately. Pass an older standalone file with EXPECT_LOOKUP=find, or set OPENREAD_HOST to the matching local executable with EXPECT_LOOKUP=search2. For mixed Chrome sessions place the original 1.0.1 HTML in the isolated export as OpenRead-1.0.1.html and use `node tests/integration/autonomous-test.mjs --mixed`.

For the voluntary Rust consumer follow [the separate Rust reader instructions](../interop/rust-reader/README.md). The compact 100 → 50 layout matches the earlier 1.5 measurement. Only 49 departing auxiliary participants share four contexts at distinct origins. The original source and 50 remaining participants have individual contexts. Preserve the 36% free-memory floor. The 50 include two replicas, one Off, 46 reachable readers and one isolated reader. Count WS including upgrade plus measured UDP from invitation approval through SHA verification or timeout, minus one payload per successful download. Use nearest-rank p95 and include failed lookups. Track reader control ≤32,768 B, search <2,000 ms and ≥95% verified among reachable readers. Report all attempts separately. A successful process exit alone does not establish the latency or traffic targets.

## Measurements

The figures below are earlier comparisons. The [mixed-source measurements](peer-parity.md) cover the follow-up build.

Product revision `b631c6f`, local HTML SHA-256 `d9e0d3d15947e204b176c55e72a5d83ca4a9569f0db81854bd60bd7613ebfbcd`. No version bump or distribution build. The pre-recovery product `cd736bc` had HTML `c4361365…f85b8`. The historical reference is `04377f0`, HTML `35b6fbaa…c401f`. Departure fixtures `528cab2` and `9e1121c` do not change the product. The latest scheduling change is confined to the room adapter. Native sources, bindings, search model, index and SDK are unchanged. The version string alone cannot identify these local builds.

### Real Chromium sessions on one machine

Chrome 159, isolated loopback WebRTC, no Rust in the departure tests. One run per row. Rows with 100 starters used a single revision each. Each reader attempted the same 68,510 B synthetic file. Reader control includes both directions. The all-reader search clock includes the roughly 10 s no-route timeout. A separate connected search for an unreplicated item had no download action after two seconds. It is outside the fixed cold population.

| Revision / layout                | Verified reachable | Under budget among reachable | Reader p95 B | Search p95 reachable / all ms | Approval through finish p95 reachable ms |
| -------------------------------- | ------------------ | ---------------------------- | ------------ | ----------------------------- | ---------------------------------------- |
| 1.5 reference 100→50             | 46/46              | 18/46                        | 94,271       | 1288 / 1787                   | 1631                                     |
| e0bd02c 100→50                   | 46/46              | 33/46                        | 63,099       | 1357 / 1782                   | 2013                                     |
| ca03d9a 100→50                   | 46/46              | 41/46                        | 61,907       | 1283 / 1287                   | 1650                                     |
| cd736bc 100→50                   | 46/46              | 45/46                        | 31,700       | 1127 / 1288                   | 1407                                     |
| cd736bc 100→30                   | 26/26              | 26/26                        | 31,839       | 797 / 807                     | 1067                                     |
| cd736bc 100→10 staggered control | 6/6                | 6/6                          | 32,297       | 790 / 10007                   | 1055                                     |
| cd736bc + 1.0.1 12→6             | 2/2                | 0/2                          | 76,150       | 787 / 10007                   | 1019                                     |
| b631c6f 100→50                   | 46/46              | 45/46                        | 31,868       | 838 / 938                     | 1254                                     |
| b631c6f 100→30                   | 26/26              | 26/26                        | 31,808       | 806 / 806                     | 1120                                     |
| b631c6f 100→10 staggered control | 6/6                | 6/6                          | 32,364       | 792 / 10006                   | 1061                                     |
| b631c6f + 1.0.1 12→6             | 2/2                | 0/2                          | 57,335       | 1293 / 10006                  | 1489                                     |

The all-reader denominator in each row includes one isolated reader with no hit. On cd736bc the matched run verified 46/47 overall, the smaller mixed run 2/3. One reachable reader still used 61,577 B. Mixed versions missed the traffic target. Reader p95 was 31,700 B with or without the isolated reader. Whole-network p95 over reachable reader windows went from 375,602 to 382,098 B on cd736bc. It includes other participants' simultaneous traffic.

Comparing the reference and cd736bc at the actual p95 reader, WS / application beyond the payload / remaining UDP were 27,768 / 15,491 / 51,012 B on the reference and 9,232 / 4,776 / 17,692 B on the candidate. These are components at one rank, not sums of different percentiles. The residual includes handshake and transport traffic and cannot be attributed to a single protocol. The corresponding reader went from five peer connections and four selected pairs to one of each. In the intermediate diagnostic trace a periodic beacon started a dial at 324 ms, before replies at 354 and 365 ms. A beacon now yields for at most an extra cold slot. Delayed introductions no longer count as competing responders without a reciprocal reply. A periodic-only room may take another 350 ms.

On b631c6f the matched p95 observation consists of 8,713 B WS, 5,282 B application data beyond the test payload and 17,873 B residual UDP, with one attempted connection and one selected pair. Reader control fell 66.2% from the reference. Whole-network reachable-window p95 rose slightly from 375,602 to 378,180 B. The population and accounting stayed fixed. The extra healing window starts **after** closing the cold measurement and never changes the original miss.

Including the isolated reader, b631c6f verified 46/47, 26/27 and 6/7 respectively. One reader in the 50% departure case used 63,273 B. The mixed run verified 2/3 overall and both reachable readers exceeded 32 KiB. The small sample makes its p95 the maximum.

The first 90% departure setup timed out before the loss event. One quiet departing viewer did not see the row in 20 seconds during the arrival burst. There are no cold measurements from that attempt. In the separate staggered run, that viewer first joined alone after the replicas and Off control. It saw the item both before and after the crowd joined. The test then removed all 90 as planned. This does not establish that every idle viewer sees every book in a sparse network.

The 50%, 70% and staggered 90% tests used 49, 69 and 89 auxiliary origins respectively. All three kept the original isolated reader and original miss in the cold measurements. In a separate window, the test reconnected the previously isolated relay to the same synthetic message bus without changing the endpoint, reloading the page or sending a new query. Before the recovery change, the 70% case needed 23,940 / 24,038 ms to show / verify the item and the 90% case did not show it in 45 seconds. On b631c6f the restored reader showed / verified the item at 50% loss 1283 / 1569 ms, 70% loss 4816 / 4915 ms, 90% loss 4303 / 4399 ms. These are single observations, not percentiles. The underlying relay partition was simulated on two local buses. Chrome, data channels, page actions and downloaded byte checks were real.

When a search is still active with zero live room peers, the adapter now retries a signed room hello on one online approved socket after 15 seconds, then after 30 seconds, then at most once a minute. It keeps no query or book identifier in that hello. The retry uses the search clock, so these times are not measured from the instant the bus heals. In the 120-second single-relay simulation, a held unresolved search sent 3,777 B against 2,271 B at idle.

### Other local evidence

The approved relay case lost its original member and first entry point. A new profile already configured for both relays joined through the remaining one, verified 736,000 B and preserved Off. A separate RTC run reached six native volunteers, restarted a host and obtained a new session key. Only local addresses were reachable.

The same-program 100,000-ID model uses 32 neighbors, 424 two-hop providers, 455 titles and a 20 ms setup assumption. Cold hit p95 was 1,958 → 1,590 ms (48/48), cold miss 2,470 → 1,910 ms (20/20 correctly absent). Warm hit/miss stayed 160/220 ms. Timers, browser throttling and network setup may dominate in practice. This is a search model, not 100,000 tabs. A separate 120 s simulated idle schedule sent 2,271 B with one relay and 23,860 B with five before transport costs.

The signed index model used 100 groups of 50 synthetic items, five languages and 17,567 JSON request/reply pairs. Reordered page reconciliation reduced bytes from 33,133,814 to 26,947,162 (18.67%). Both runs found 5,400/5,400 selective queries and correctly missed 100/100 absent queries. A broad term returned 600 of 5,000 possible hints due to the per-group cap. After withdrawal and reconciliation 4,900/4,900 remained. Until a stop arrives or a lease expires, stale hints are possible. Native SQLite search separately handled 20 consecutive catalogs of 100,000 rows in 52.26 s, with 240 expected title hits, 20 ISBN matches, 20 correct misses and title hit p95 6.16 ms. This measures sequential local batches only.

Sixteen paired synthetic churn schedules increased mean ready files at 128 KiB from 2.375 to 5, completing the same nine approved items with 434,176 B. Larger equally rare items may wait longer. In Chrome, an approved standby repaired after loss of the original and a withdrawn job absorbed 916,918 late bytes without advertising a replica. Confirmed session copies do not establish distinct operators.

## Local receipts

The integration checkout retains logs under `release/openread-v1-evidence/unified-peer/`, outside Git and the trial archive. See `owner/recovery/` for b631c6f, `owner/final/` for cd736bc, and `qa/`, `perf/`, `se/`, `tl/` for the individual experiments. The macOS arm64 debug binary on b631c6f contained the new HTML exactly once. The SDK, Python against both bindings, Rust room reader, web text lookup, replica, peer exchange, approved fallback and mixed version tests passed on this build.

At `3c0d605` the same reader verified 524,325 bytes (262,144 + 262,144 + 37) from each of six isolated sources in separate runs. SHA-256 `171929fc88d817ab5cdbecbfdbb3545d2575b33144c1cec0afaf9c3bb28e0656`. Each run matched “Vườn độc lập” by unaccented words and ISBN-13, then observed removal and refusals for both manifest and piece. Current sources selected lookup. The 1.0.1 and 1.5 browser sources selected find and both older native builds selected search2. The 1.5 host was a local build. The 1.0.1 host was the cached release binary. The JS SDK checked a separate 570,000-byte file with native withdrawal. The web app used lookup with a withheld host catalog and verified 598,000 bytes. All are local implementation evidence.

The current SDK fetched 570,000 B with SHA verification and refused the withdrawn item. The Rust room reader consumed a browser listing via Node signaling and a Chrome WebRTC carrier. Its application and framing are Rust. This is a separate implementation in the same project, not an outside author or a Rust-only transport. Portable checks with the SDK, browser example and Rust reader were run from an export without application sources.

## External study plan only

Before any future trial obtain separate authorization for each operator, device, network, retention period and resource budget. Use a separately written client built from the public documents and vectors alone. Run matched synthetic catalogs on consenting browser and host volunteers. Rotate which participant leaves, disconnect a rendezvous, suspend and resume a physical device, revoke a listing and measure convergence when partitions heal. Record anonymous per-run counts, setup time, verified successes, no-route attempts, missed withdrawals, idle and active bytes and CPU. Track resource ceilings and withdrawals over 30 days. Stop on lost consent, budget exhaustion or unexpected traffic. A count of keys or isolated sessions cannot establish administrative independence.
