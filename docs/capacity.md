# Local capacity checks

These observations compare v0.17 (`b711684`) with the v0.18 development build. They are workloads that passed on one arm64 Mac with 24 GiB of RAM, not supported maximums. No public relay or live collection was used.

Run these commands from the repository root with Node 24 and the project dependencies installed.

## Chrome and Rust on loopback

Build with `npm run test:rotation` using Node 24, Chrome and the Rust toolchain. The browser maintained six simultaneous Rust channels. The requested file came from the fifth host, both through direct relay announcements and when only other hosts received its announcement. Bringing up the sixth during a download did not interrupt it. Restarting a host changed its key.

Run `RTC_CLIENTS=24 node tests/integration/client-capacity.mjs` against the debug host. Twenty-four independent client instances in one Chrome page each established an RTC channel to a single Rust process. All downloaded the synthetic file and verified SHA-256. Replacing one client left the others connected. The previous build admitted only 16 of 17 in the baseline test.

## Simulated network

Run `node benchmarks/capacity-benchmark.mjs hosts 80` or `node benchmarks/capacity-benchmark.mjs volunteers 40`. The harness uses synthetic listings, a virtual 20 ms round trip and real signing for host signaling. The last peer holds the only matching book. CPU and RSS include Node and the fixtures. Byte totals exclude transport framing and ICE.

| Hosts | Version | Peak channels | First hit |      CPU |  Peak RSS | Application bytes |
| ----: | ------- | ------------: | --------: | -------: | --------: | ----------------: |
|    40 | 0.17    |             4 |      Miss |   990 ms | 73.75 MiB |           106,986 |
|    40 | 0.18    |            40 |  24.435 s | 1,172 ms | 78.86 MiB |           184,195 |
|    80 | 0.17    |             4 |      Miss | 1,478 ms | 82.72 MiB |           170,506 |
|    80 | 0.18    |            80 |  49.435 s | 2,164 ms | 82.39 MiB |           358,975 |

A second query over open channels took 280 ms for 40 hosts and 540 ms for 80. Pacing increased cold time to the fourth host from 60 ms to 1.935 s. In volunteer mode the last of 40 was found in 280 ms with 1,463 application bytes. A first-wave hit stopped after three requests in 20 ms. The old build missed the last volunteer.

For catalog scaling run `node benchmarks/discovery-benchmark.mjs 1000000`. The 32 MiB automatic import budget stops the synthetic catalog at page 4,916. This exercises the search-only path. The budget is measured in serialized bytes. Decoded objects, browser rendering, connection state and temporary buffers use additional memory.

Run `node benchmarks/search-benchmark.mjs` with Chrome for offline input-to-layout timings at 500, 10,000 and 100,000 synthetic books. It bundles the catalog and view in memory against `apps/web/index.html`.

### Comparing older layouts

Save the current harness path with `bench="$PWD/benchmarks/capacity-benchmark.mjs"`. In the same shell, change to the root of a separate copy of the older revision with its dependencies installed. The stdin form loads that revision's JavaScript files from its root.

```sh
# v0.17 (b711684)
node --input-type=module - hosts 40 --baseline < "$bench"
# v0.20 (277f5fe)
node --input-type=module - hosts 80 < "$bench"
# v0.21 (85c54d5), before compact routing
node --input-type=module - hosts 80 --compact --saturated --expect-legacy < "$bench"
```

## Real 20-client comparison

Three alternating pairs of loopback runs used Chrome 159 and a local Rust debug host. At eight seconds 16/20 clients were ready on v0.17 and 20/20 on v0.18 in every run. All ready clients verified the 375,000-byte synthetic download. These are medians for different amounts of completed work.

| Metric                          |              v0.17 |               v0.18 |
| ------------------------------- | -----------------: | ------------------: |
| Last successful connection      |            2.908 s |             3.677 s |
| Group download and verification |            1.183 s |             1.241 s |
| Rust CPU / peak RSS             |  750 ms / 39.4 MiB | 1,050 ms / 44.7 MiB |
| Chrome CPU / peak summed RSS    | 900 ms / 684.1 MiB |  960 ms / 698.4 MiB |
| RTC application bytes           |          6,017,104 |           7,521,380 |
| Signaling bytes                 |            279,858 |             302,014 |

Process samples every 100 ms included Chrome subprocesses, which may double-count shared memory. Application counts include both directions before the first verification round finished, excluding network headers. The baseline omitted debug symbols. Download time ranged from 0.280 to 1.440 seconds across runs. These local tests do not predict Internet latency.

## TURN on loopback

Four paired Chrome 159 runs transferred 714,000 synthetic bytes with matching SHA-256. Median click-to-download time was 181.5 ms direct and 461 ms with UDP relay candidates on both ends. Both sent 715,999 application bytes. The relay processed about 1.55 MB across both directions. Combined browser CPU time was 219.5 and 313 ms respectively. The fixture used about 85 ms CPU and 2.78 MiB peak RSS. One additional pair was excluded because ICE statistics were still pending. Local polling and scheduling affect these numbers. They do not predict WAN latency or billing.

Run `npm run test:turn` with Chrome and the local cached Rust debug dependencies. The fixture checks the exact rtc-turn 0.21.4 example digest before compiling a loopback-only variant. It permits traffic only between its own allocations.

## Revision-aware routing in 0.21

Run `node benchmarks/capacity-benchmark.mjs hosts 80 --routing` on Node 24. Repeat with `--saturated`, `--stale` or `--miss`. The fixture uses signed offers and a simulated 20 ms round trip. Only the last host has the requested file. The baseline is 0.20 at `277f5fe`.

| Scenario | Hosts | Time to first match | Follow-up query | Hosts queried on follow-up | Follow-up bytes |
| -------- | ----: | ------------------: | --------------: | -------------------------: | --------------: |
| 0.20     |     4 |            1,935 ms |           40 ms |                          4 |             290 |
| 0.21     |     4 |            1,025 ms |           20 ms |                          1 |             149 |
| 0.20     |    80 |           49,435 ms |          540 ms |                         80 |           3,862 |
| 0.21     |    80 |           24,965 ms |           20 ms |                          1 |             149 |

Faster pacing accounts for the initial improvement. Hosts arriving one at a time can still receive the first query. At 80 hosts, routing added 89,360 bytes for summaries. Total application traffic over 60 seconds and the follow-up query rose from 358,975 to 452,902 bytes. All known hits were found in the measured cases. A stale revision or saturated bitmap required all 80 requests and 540 ms on the follow-up. A miss also contacted all 80 hosts, three at a time. In one synthetic million-title workload all 8,192 bits were set by title 58,592. The bitmap stops providing useful selectivity at that point. This measurement covers bitmap saturation, independent of database indexing.

## Reader workflow and peer growth

The 0.22 reader comparison used the same two synthetic editions, Chrome 159 and a loopback signaling relay. The before build was 0.21 at `85c54d5`. The after HTML digest starts with `8b213120`. The comparison covers 15 states at 320×640, 360×800, 390×844, 768×1024, 1024×768 and 1280×720 in English and Vietnamese, with both color schemes. The 360 captures per build emulate viewport size and touch. No physical tablet or phone was tested.

At 320×640 with the edition group expanded, the first download button ended at 857 CSS pixels before the changes. It ended at 598 pixels in Vietnamese and 601 in English afterward. No page or dialog overflowed horizontally. A separate keyboard run verified that retry retained the query and downloaded the selected digest. Run `node tests/integration/ux-test.mjs` for the focused workflow and `node tests/integration/leaderless-test.mjs` and `node tests/integration/relay-privacy.mjs` for the invitation and storage checks. The TLS fixture requires OpenSSL. Run `node tests/integration/cache-test.mjs` after building the Rust debug host for the restart and withdrawal cases.

In a separate single-machine Chrome test, 2, 4 and 8 reader profiles opened all 1, 6 and 28 direct pairs. Setup took 822, 1,907 and 5,709 ms. Aggregate browser CPU was 432, 1,097 and 3,809 ms. Summed RSS reached 971, 1,496 and 2,301 MiB and may count shared pages more than once. File descriptors reached 259, 359 and 607. Signaling used 18,042, 102,128 and 485,980 bytes. These single observations illustrate full-mesh growth. They do not predict a safe maximum or Internet performance.

## Saturated routing in 0.23

Run `node benchmarks/capacity-benchmark.mjs hosts 80 --compact --saturated` with Node 24. Compare with `--routing --saturated`, then repeat with `--stale` and `--miss`. These simulations use signed messages and a virtual 20 ms round trip. With all bits set, the four-host routing exchange fell from 4,468 to 380 application bytes. At 80 hosts it fell from 89,360 to 7,600 bytes. Total traffic in the 80-host fixture fell from 457,067 to 378,827 bytes including signaling padding. Cold discovery still took 24,965 ms. The warm search still needed 80 requests and 540 ms. A selective mask cost one extra request byte and located the target in one request and 20 ms. A stale mask was never used to exclude a host.

In six Chrome and Rust loopback runs the same 714,000-byte file verified each time. With 165 synthetic files chosen to fill the mask, only the new browser paired with the new host used 95 bytes for routing. The three pairings with at least one older endpoint used 1,117 bytes each. A sparse mask used 1,118 bytes for the new pair. Manifest and piece traffic stayed unchanged. A million repetitive Vietnamese titles used only 1,089 of the 8,192 bits, so title count alone cannot predict saturation.

The tablet touch layout now folds the filters initially. At 768×1024 and 1024×768 the first download action in the same edition group ended at 618 and 562 CSS pixels. In the previous layout it ended at 697 and 641. Keyboard retry retained the query across all six viewport sizes. Changing language preserved the chosen group in 150 checks covering 25 widths, two languages and three theme choices.

## Sparse discovery in 0.24

Run `node benchmarks/neighbors-benchmark.mjs 1000` with Node 24. This is a graph model using the application's neighbor selection. Each requested edge succeeds, both ends share it and healthy links stay open. It models neither ICE nor transmission time.

| Synthetic members | Complete mesh | Simultaneous arrival | Sequential, common roster | Sequential, no history or replies |
| ----------------- | ------------- | -------------------- | ------------------------- | --------------------------------- |
| 12                | 66            | 36                   | 50                        | 37                                |
| 80                | 3,160         | 480                  | 761                       | 487                               |
| 1,000             | 499,500       | 9,000                | 16,595                    | 10,652                            |

In the 1,000-member model, rebuilding every distant shortcut after each arrival would retain 257,407 edges. Reusing existing links and repairing adjacency cut that to 16,595. The price is uneven distribution. The busiest member held 80 links. When half the group searched exhaustively, 376,988 pairs became connected. Graph connectivity cannot guarantee that an individual search reaches a particular book.

For Rust host discovery, an 80-host simulation with signed presence and 20 ms responses initially connected 14 hosts instead of 80. A match at the first additional source took 120 ms. A match at the last source or a miss took 20,555 ms instead of 540 ms on an already connected group. This is the latency cost of deferred dialing. Sustained demand reached all 80 and kept those connections open.

In one isolated Chrome 159 run on macOS ARM64, ten browser contexts started with 30 pairs after 15 seconds, compared with 45 on 0.23.2. Peak concurrent incoming negotiations were 3 and 31 respectively. Peer IDs, timing and join order affect these counts. In the new build the reader found a second source outside its initial neighborhood after **Search more**. Another member left during the transfer. All 48 previously open channel ends among the remaining members stayed connected, and the 16,777,223-byte synthetic file matched its SHA-256. A fresh profile rejoined via the approved loopback relay. This exercise does not measure performance across NATs or independent devices.

## Distributed text search in 0.26

Run `node benchmarks/text-benchmark.mjs 100000` with Node 24. Repeat with 100, 1000 and 10000. To compare with 0.25, copy the same script to that checkout's benchmarks directory and add `--legacy`. The fixture builds a ring of IDs and one reader's two-hop neighborhood. It exercises the indexes and discovery logic with synthetic transport. At 100,000 IDs this means 32 adjacent volunteers, 424 sources and 455 listings. It does not run 100,000 browsers.

The model uses a 20 ms round trip, known contacts and 350 ms per explicit continuation. Warm connections are open. Cold entry waits 850 ms, spends 20 ms on the first channel and adds a channel every 320 ms. Times exclude CPU, rendering and relay discovery. Ordinary queries cover 48 synthetic targets, weighted toward Vietnamese spelling and terms in different fields.

|  Roster | Warm p95 | Cold p95 | Cold over 2 s | Warm miss | Cold miss |
| ------: | -------: | -------: | ------------: | --------: | --------: |
|     100 |    60 ms |   3.13 s |         14/48 |     80 ms |    4.41 s |
|   1,000 |    80 ms |   4.73 s |         27/48 |    140 ms |    6.33 s |
|  10,000 |   120 ms |   9.30 s |         35/48 |    180 ms |    8.89 s |
| 100,000 |   160 ms |   8.25 s |         36/48 |    220 ms |   10.81 s |

The 2 s p95 goal held only for warm queries in this simulation. At 10,000 IDs six cold queries needed another page. At 100,000 IDs the 95th percentile needed the 24th connection. With all counters saturated, warm p95 was 160 ms. A stale negative mask still found the target after 32 probes. Replacing the intermediaries after a simulated 1.5 s absence recovered a match 40 ms after the new channels opened.

With continuation, the largest fixture found 48 of 48 ordinary targets versus 12 on 0.25, and 455 of 455 listings for a common title versus 392. First-wave ordering alone cannot ensure complete results. One selective search sent a common term instead, taking 94 requests and 265,082 JSON bytes to exhaust the results. Median warm first-search traffic fell from 1,376 to 595 bytes. A miss rose from 1,344 to 1,920 bytes. Receiving all 32 volunteers' old and new masks costs 65,536 bytes before framing, versus 32,768 before.

On macOS ARM64 the main workload, including setup and continuation, took 748 ms of CPU versus 516 ms on the earlier code. Sampled RSS was 116.9 versus 115.4 MiB and the process used 12 versus 11 sampled file descriptors. These include the fixture and omit real RTC sockets. A separate Rust debug test with one million synthetic names measured 3.29 ms p95 for `search2`. Index construction rose from 8.49 to 32.20 seconds and peak RSS from about 234 to 452 MiB. The extra postings for short terms increase resource use, including on hosts that only serve older clients. Allow for overlapping catalogs during a rescan.

## Cold entry in 0.29

Run `node benchmarks/text-benchmark.mjs 100000` and substitute the smaller roster sizes below. The [0.26 workload](#distributed-text-search-in-026) still uses known contacts, synthetic 20 ms setup and request times, and 48 ordinary queries. At 100,000 IDs the simulation materializes one reader's 32 neighbors, 424 sources and 455 listings. The timer starts at search dispatch, after typing. It includes any explicit continuation needed for the first usable hit.

|     IDs | Cold p95 before | Cold p95 now | Over 2 s now | Warm p95 now | Cold miss now |
| ------: | --------------: | -----------: | -----------: | -----------: | ------------: |
|     100 |        3,130 ms |       838 ms |         0/48 |        60 ms |      1,094 ms |
|   1,000 |        4,730 ms |     1,158 ms |         0/48 |        80 ms |      1,478 ms |
|  10,000 |        9,300 ms |     1,606 ms |         0/48 |       120 ms |      1,990 ms |
| 100,000 |        8,250 ms |     1,862 ms |         1/48 |       160 ms |      2,374 ms |

The browser can start expanding 350 ms after joining. During a search, a successful outbound setup can shorten the interval between starts to 64 ms when no other negotiation is pending. Stalls keep the slower schedule. With only one volunteer's counters, term selection favors the longer word. All 48 targets were found after continuation at each size. Reversing which word was most selective at 100,000 IDs raised usable p95 to 2,804 ms. With 80 ms setup, reaching the 24th channel took 2,313 ms. The 2 s target depends on the query and connection conditions.

Earlier connections have a cost. In a separate mock of a miss, starts in the first two seconds rose from 4 to 26 and outgoing catalog and routing data from 16,620 to 209,274 bytes. In the initial 0.29 scheduling profile on macOS ARM64, the largest ordinary workload took about 734 ms of CPU versus 737 ms previously. Peak RSS was about 117 MiB for both. The Node process reached 12 sampled descriptors including the stress run. These measurements exclude real ICE and network costs.

In a separate loopback run on the initial build (`696bf02`), ten Chrome profiles opened 30 of 45 possible idle connections. A search reached a source outside the reader's initial neighbors in 49 ms. An unrelated member left during transfer. The reader verified 16,777,223 bytes in 1,376 ms from search. This single-machine check cannot predict Internet latency or NAT traversal.
