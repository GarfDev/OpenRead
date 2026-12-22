# Mixed volunteer measurements

Local follow-up to the [first integration](unified-peer.md) and [45-item ledger](peer-ledger.md). Product snapshot `ef3c154`, standalone source `0800cc3`, exported suite `749ce17`, optional Python scheduling check `9183d6d`. No change to UPP 1, either transport version, discovery defaults or consent requirements. No release approval.

See the [later handoff trial](peer-handoff.md) for the separate room mirror, updated byte counts and the new burst results. The tables here preserve the earlier measurements.

## Who can serve

The web reader assigned two pieces to a consenting room source and one to Rust over native RTC. Replacing Rust with the separate Node provider produced the same split. Both runs used the same 524,325-byte synthetic TXT with SHA-256 `171929fc88d817ab5cdbecbfdbb3545d2575b33144c1cec0afaf9c3bb28e0656`. The web source stopped sharing. The reader retained its private copy. After removing only that test copy via the UI, a new ISBN request retrieved all three pieces from the remaining volunteer. The capacity hint limits pending work on an eligible route. It gives no source priority by implementation, rights over other sources or new permission to serve.

The [standalone provider](../interop/browser/README.md#standalone-provider-and-mixed-sources) and Python reader also ran from a directory exported without the product, host, SDK or vector files. A fresh local relay, signed discovery, an encrypted answer and a Chrome data channel carried the session. The reader checked Vietnamese title and ISBN, manifest, pieces, file digest, revised search and refusals after withdrawal. The example serves one fixture on one binding. This project wrote both programs. External authorship, independent operators and a separate implementation of the full signed index and repair protocol remain open.

The new web client used `lookup` with the new Rust binary and `search2` with the 1.0.1 and 1.5 binaries. All three loopback runs matched a 598,000-byte file, with a negative year control. Use `OPENREAD_HOST` to select each known binary and set `EXPECT_LOOKUP=search2` only for the older hosts. The Rust consumer used a Chrome carrier to read from the new web publisher.

## Same-device Chrome

Use the [loopback setup](unified-peer.md#measurements) with fresh synthetic profiles. Chrome 159 on macOS ARM64. The 100-session compact fixture uses four contexts for the 49, 69 or 89 auxiliary departing origins. It keeps separate profiles for each survivor. Two approved copies and one Off control remain. Each row retains one reader without a signaling route for the cold measurement. Recovery is measured separately from restoring the bus. No Rust service participated in these measurements.

| Departure                 | Verified with route / all | Reader p95 B | Search p95 ms with route / all | Group control p95 B with route / all | Verified after reconnect ms |
| ------------------------- | ------------------------- | -----------: | ------------------------------ | ------------------------------------ | --------------------------: |
| 50 of 100                 | 46/46 · 46/47             |       31,896 | 886 / 1,076                    | 386,510 / 394,331                    |                       1,087 |
| 70 of 100                 | 26/26 · 26/27             |       31,268 | 799 / 811                      | 305,988 / 321,993                    |                       4,390 |
| 90 of 100, burst          | 6/6 · 6/7                 |       31,769 | 793 / 10,006                   | 155,853 / 411,639                    |                       4,453 |
| 90 of 100, staggered      | 6/6 · 6/7                 |       32,351 | 791 / 10,011                   | 92,434 / 457,650                     |                       4,444 |
| 6 of 12, mixed with 1.0.1 | 2/2 · 2/3                 |       56,941 | 795 / 10,007                   | 72,698 / 86,977                      |                  unmeasured |

Each row represents one run. Percentiles use nearest rank. The isolated reader timed out after 10,049, 10,004, 10,006, 10,011 and 10,007 ms respectively. The first two all-reader p95 values omit the single slowest observation by definition. Control is bidirectional WS plus metered UDP minus exactly one verified 68,510-byte payload, zero subtraction on a miss. Group control includes other participants' work during the same window. Gross cumulative group WS plus UDP before departure and at the end of the cold phase, including file data, was 13,048,951 → 31,178,702 B, 15,490,502 → 25,114,208 B, 33,137,498 → 36,317,618 B, 20,006,212 → 22,740,610 B and 745,542 → 1,211,600 B respectively. Setup durations differ.

**Burst setup failed.** The same quiet departing viewer again had no listing at the 20-second deadline. Its meter saw 17 pairs and 9,248 B of catalog traffic. In the staggered control it joined before the crowd, saw the listing twice and recorded 14 pairs and 40,644 B of catalog traffic. An idle sparse neighborhood need not include any of the three sources. Counters establish activity but cannot identify individual catalog contents or the missing edge. The viewer never issued a search. The fixture now defers its original assertion until after independent cold and healing observations. The burst run still exits nonzero. The previous setup-only failure had no cold denominator. A separate instrumentation attempt also stopped before loss because an ICE meter key was ambiguous. The meter now uses both SDP origin session ID and ICE fragment and retains its uniqueness check.

**Mixed control missed the goal.** At matched 100→50 scale, reader p95 went from 94,271 B on 1.5 to 31,896 B, while whole-group reachable-window p95 went from 375,602 to 386,510 B. The new rank consisted of 8,176 B WS, 5,890 B application beyond the payload and 17,830 B residual UDP. All 46 reachable readers fit 32 KiB in this run. The mixed maximum was the new reader using two pairs, 11,708 + 17,921 + 27,312 B. The legacy reader used one pair, 7,967 + 12,735 + 18,031 B. Routing and text masks contributed 9,045 and 7,420 application bytes respectively, compared with 264 B at the matched same-version rank. Both mixed readers exceeded the budget. Even subtracting every mask byte would leave 47,896 and 31,313 B. That subtraction is an estimate only. Residual UDP includes setup and transport costs. Preserve old mask encodings until compact support is negotiated and preserve fallback when one path fails.

## Resident titles and limits

The opt-in debug test at `ca48b80` held **one** SQLite FTS index of two million generated rows in memory. Four languages, 240/240 selective queries, 20 correct misses and one ISBN matching all 20 expected positions. Build 75.986 s, hit p95 4.707 ms, total 76.889 s and process peak RSS 1,218 MiB. The prior 20 consecutive batches are separate historical evidence. The test uses streaming input, ordinary pressure checks and soft stop thresholds of 3 GiB and 300 s. A check can lag the allocation that crossed its threshold. It measures local serial search, excluding browser transport, concurrent readers and host rescan overlap. It does not establish WAN scalability.

## Reproduction

Use the [isolated trial kit](peer-trials.md) and repository root. Run one Chrome workload at a time. Keep stderr and exit status alongside stdout. The reporter accepts a complete cold transcript even if a separate idle check failed. Check both.

```sh
cargo test --manifest-path apps/host/Cargo.toml --offline --locked resident_multilingual_index -- --ignored --nocapture
node --test tests/upp-routing.test.mjs tests/swarm.test.mjs tests/relay-rotation.test.mjs tests/index-pages.test.mjs
python3 -B interop/browser/routing_vectors.py --allocation < protocol/vectors/allocation.json | node protocol/check.mjs --allocation
node interop/browser/publisher-test.mjs --provider
node interop/browser/publisher-test.mjs OpenRead.html --paired
node interop/browser/publisher-test.mjs OpenRead.html --paired --alternate
node tests/integration/rtc-text-test.mjs
node tests/integration/autonomous-test.mjs --full --compact --loss=90 --heal > burst.log
node tests/integration/autonomous-test.mjs --full --compact --loss=90 --staggered --heal > staggered.log
node benchmarks/reader-report.mjs burst.log staggered.log
```

Replace 90 with 50 or 70 in the burst command for the smaller departures. See [the original commands](unified-peer.md) for the mixed run. Local logs under `release/openread-v1-evidence/unified-peer/owner/parity/` include `paired-*.log`, `scale-mixed.log`, `cross-*.log`, `rust-749ce17.log`, `alternate-749ce17.log`, `resident.log` and `metrics.txt`. These stay outside the export.

## Export checks

The local archive of `749ce17` kept all 202 tracked files byte-identical after the web build. Format, lint and 285 JS tests passed. The standalone HTML SHA-256 was `b59341ea836e249322535c9eb48c147b1b48a0d206c450a6884877797a4eaad1`, embedded once in the debug host. Rust passed 42 tests with three opt-in measurements excluded from the default command. The resident index ran separately. Six Python and three Node binding checks passed. Python and web agreed on the five allocation cases at `9183d6d`. The old answer sheet stayed byte-identical. The approved secondary rendezvous transferred 736,000 bytes after loss of the first path. The replica exercise verified withdrawal and no automatic restoration after reload. All network measurements used synthetic loopback traffic.

## Endurance checkpoint

The original in-memory journal `owner/local.jsonl` ran once from 2026-12-22 21:57:26.339 to 22:57:27.274 UTC. The continuity reader accepted 31 samples over 3,600,935 ms including expiry. SHA-256 `46a351dd2200ed46e3e404bfad5dca96b9f6dd94e782be7a077a354a8993cd80`. No samples were copied into the RTC study.

A smoke test completed two actual exchanges. One new hourly run began at 2026-12-22 22:57:32 UTC under loopback-only isolation from an unchanged export of the SDK, runner and binaries. At this checkpoint it was **incomplete**, 1/721 slots verified. The first sample verified 570,000 bytes and withdrawal, with 509 ms child CPU and 87 MiB peak child RSS. Its final scheduled slot is 2027-01-21 22:57:32 UTC. Ordinary sleep, process termination or a missed slot may end the study. A clean finish would establish periodic observations on one machine, without continuous availability evidence.

Read the current state from the original checkout. The [trial instructions](peer-trials.md#hourly-verified-loopback-study) explain how to stop and interpret incomplete results. Keep the run singular.

```sh
dir=release/openread-v1-evidence/unified-peer/owner
node benchmarks/read-continuity.mjs "$dir/local.jsonl"
python3 -B benchmarks/rtc-endurance.py read "$dir/parity/study.jsonl"
```
