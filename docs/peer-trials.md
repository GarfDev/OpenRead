# Volunteer trial kit

This kit contains synthetic tests, the standalone reader, both transport specifications, the SDK, reader examples, source and lockfiles. It does not include a dependency cache, a list of operators, a network profile, credentials or personal library data. Never start the HTML online as part of an offline test. Its normal default is discovery on. Opening with `#invite` lets a user approve a private group first.

## Export and verify a local trial

Run from the repository root. Choose a fresh output name. Give the archive to no one without separate authorization.

```sh
git rev-parse HEAD
mkdir -p release/trials
kit="release/trials/peer-$(git rev-parse --short HEAD).tar.gz"
test ! -e "$kit" && git archive --format=tar.gz --prefix=OpenRead/ -o "$kit" HEAD
shasum -a 256 "$kit"
```

After extracting, use a fresh directory and the existing local package caches. Keep data outside any library. The first three commands below are socket-free.

```sh
node protocol/check.mjs
node protocol/check.mjs --input | python3 -B interop/browser/routing_vectors.py > answers.json
node protocol/check.mjs answers.json
npm ci --ignore-scripts --no-audit --no-fund --offline
node --max-old-space-size=80 benchmarks/continuity.mjs smoke.jsonl smoke
node benchmarks/read-continuity.mjs smoke.jsonl
```

Use [the integration commands](unified-peer.md#reproduce-locally) for product tests. The browser tests require a disposable profile and operating system isolation with loopback only. The large test requires the macOS free memory guard. Stop on memory pressure, unexpected traffic, a failed assertion or withdrawal of consent. Do not open firewall ports or install a startup service.

## Elapsed time

The continuity harness exercises real signing, lookup normalization, file checks and missing-source behavior over **synthetic in-memory links**. It rotates loss of 50, 70 and 90 of 100 logical members. The isolation phase must fail with no source. Timing begins when three willing survivors become visible. A real 60-second expiry check begins once enough time has elapsed. This does not establish network uptime.

```sh
nice -n 15 node --max-old-space-size=80 benchmarks/continuity.mjs hour.jsonl local
node benchmarks/read-continuity.mjs hour.jsonl
```

The runner opens a new journal exclusively and syncs each row. Smoke lasts three seconds. Local mode samples every 120 seconds for an hour. Month mode samples every 300 seconds for 30 elapsed days. Choose a fresh file per run. Do not resume, splice or backfill. A sibling file named `hour.jsonl.stop` stops at the next tick. SIGINT also works. Missed intervals above the allowed gap (125% with at least two seconds of slack), a two-second clock discrepancy, RSS reaching 160 MiB, CPU reaching 500 ms for a sample, or a 5 MiB journal limit stop the run. The reader returns nonzero for incomplete, stale, interrupted or invalid data. Leave the machine's normal sleep settings intact.

## Hourly verified loopback study

The separate Python runner uses a real signed RTC connection between a temporary Rust host and the SDK adapter at each hourly sample. It verifies a 570,000-byte synthetic file, a new empty search and denials after withdrawal. It does not keep the host running between samples. It measures opportunities to complete exchanges on one machine. It cannot certify continuous service or independent administration.

Use a dedicated, unchanged export, with Python 3.9+, Node 24, locked dependencies and OS-enforced loopback isolation. From the export root build once as below. Keep the export available until the study ends. Do not start another run when one is already active.

```sh
cargo build --manifest-path apps/host/Cargo.toml --offline --locked
node packages/sdk-js/build-loopback.mjs
nice -n 15 python3 -B benchmarks/rtc-endurance.py smoke smoke.jsonl --local-only
python3 -B benchmarks/rtc-endurance.py read smoke.jsonl
```

After a successful smoke and explicit local consent, substitute `month study.jsonl` for `smoke smoke.jsonl` once. Read with `python3 -B benchmarks/rtc-endurance.py read study.jsonl`. Exit 2 indicates an incomplete, stale or stopped run. Create `study.jsonl.stop` beside the log to stop. The runner checks it at least once per minute between probes. No automatic restart, sleep override or backfill. A process exit without a terminal record is incomplete even if the previous check passed.

The plan has 721 slots including both ends of 30 elapsed days. A start over 30 seconds late, a two-second wall/monotonic discrepancy, changed binary or SDK pins, a failed assertion or a 45-second exchange timeout stops it. The journal has a 1 MiB ceiling. The Node heap setting is 80 MiB. After each exchange, the runner stops at eight seconds of child CPU or 256 MiB peak child RSS. These are sampled stop thresholds, not hard limits or combined memory measurements. Keep the original journal for any interruption.

## Outside evidence still required

No approved independent device inventory or participant consent is present in this checkout. The following is a plan for a separately authorized trial. No field trial is started by the kit.

1. Obtain an explicit operator, device, network, data, retention, budget and stop agreement per participant. Use distinct operator attestations rather than counting keys. Keep the mapping private. Provide a withdrawal contact and stop control for each. Obtain a separate review decision before proceeding.
2. Use only synthetic fixtures and approved rendezvous. Include distinct operators for two providers and a reader plus a separately removable signaling path. Rotate browser, native and external implementations across roles. Include physical phones, tablets and computers on Wi-Fi, cellular, NAT and CGNAT. Log unavailable paths. Test optional private TURN separately if already authorized.
3. First verify the external implementation against the exported spec and vectors without sharing reference code. Repeat the same query, manifest, verified transfer, refusal and control-file check on each binding. Record author independence and implementation revision, without operator names.
4. Remove founder dependencies only inside the trial. Test staggered entry, no common rendezvous, wake, network change, provider and relay departures, limits and withdrawal. Vary loss across 50%, 70% and 90%. Include an inaccessible control and a partition with a known restore time. Record misses, permissions, estimated and independently confirmed availability, time until a verified result and stale visibility after reconnection.
5. Repeat across a large multilingual catalog with a known recall baseline. Measure CPU, RSS, descriptors, bytes, storage, battery and user-visible latency. Count all attempts. Report reachable and all-reader nearest-rank p95 separately. Keep healthy and failed routes. Compare paired versions under matched load.
6. A real 30-day study requires continuous contemporaneous device journals, repeated verified exchanges, daily integrity and consent checks, no central operator intervention and explicit gap accounting. Any gap breaks the continuous run. Synthetic local sampling cannot close this item. Stop if a budget is reached or consent changes. Retain only approved aggregate evidence, then expire trial data as agreed.
