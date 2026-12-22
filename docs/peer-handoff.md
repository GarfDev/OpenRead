# Volunteer handoff and departure checks

On `work/unified-peer`, the [separate room implementation](../interop/browser/README.md#signed-page-and-permitted-file-handoff) at `3446d39` works with the web reader at `92a856b`. Both were written by this team. UPP 1, browser room v3 and native RTC v1 retain their identifiers. No outside author, independent operator or release sign-off is implied. See the [ledger](peer-ledger.md) and the [preceding measurements](peer-parity.md).

## Reproduce

Use Node 24 with the locked packages already cached. For every live run use a disposable Chrome profile inside an operating system sandbox allowing loopback only. No public relays, shared files or live installations are needed. The desktop test used macOS arm64, Chrome 159.0.8154.113, a private synthetic relay, no external ICE service and synthetic TXT data.

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
npm run check
npm run test:browser-wire
node interop/browser/publisher-test.mjs OpenRead.html --handoff
```

The [portable vector](../protocol/vectors/index-pages.json) freezes its own time. The browser module and the separate consumer both verify the same full page, insertion and removal. The removal previously lost the base before the next generation arrived. A catalog change now retires the prior page and strips rows that no longer match. The remaining rows can reconstruct the next signed generation privately. A retired page cannot appear in a search or serve a request.

In the live test the publisher starts with page publication disabled. The mirror needs a separate cache choice. After enabling publication, each of three generations transmits 1, 1 and 0 rows respectively, producing pages of 1, 2 and 1 rows. The second file stays metadata-only. The mirror refuses a file copy without the explicit synthetic grant. With that grant it verifies the manifest, piece and 4,000-byte TXT with SHA-256 `fb44542d3ff891fcb3916cde8411319c2ddd03716f5e456cad4629047b797aa5`. The original publisher withdraws this file and leaves. Its withdrawal does not cancel the mirror's distinct file grant.

A fresh browser consents to cache and serve pages. It echoes the updated seal, sees only the authorized file as downloadable, checks its source label in Vietnamese at 320 px and English at 768 px and downloads the same bytes. Withdrawal of the remaining source leaves the browser's verified copy private. A new session retrieves the surviving signed metadata from that browser after the first mirror clears its state. The post-expiry request returns null. This is a live one-slot handoff using three RTC connections and a blank Chrome transport. The separate program does not implement general background replication or relay stop subscriptions.

## Partition and resource bounds

The partition test in [index-pages.test.mjs](../tests/index-pages.test.mjs) uses real signatures on simulated links and a controlled clock. Two issuers offer the same digest. Both caches disconnect. A fresh reader still gets both hints at 15 s. One cache receives the delayed withdrawal and the next observation 500 ms later sees only the unaffected issuer. The other misses the stop, refreshes only the unaffected issuer and still has both hints at 59,999 ms. At 60,000 ms the old proof expires. A fresh reader after rejoin receives only the surviving source. These are observation points on the fixture clock. An expired hint cannot recall a private copy. Fresh sessions have no durable record of stops missed before joining.

The web details dialog distinguishes local, remote, conflicting and offline descriptions. A title and edition now stay together when a source leaves. Local files retain their own description. A verified digest identifies bytes and does not certify bibliographic claims.

Conservation mode halves the room limits for incoming frames, answers, probes and verification work, and reduces the signing limit from 12 to 10 pages per second. Reconstructed pages count toward the 14 KiB ceiling even with a small delta. A 16-page cache therefore has at most 224 KiB of serialized full-page bodies. Actual heap, CPU time, other caches, signaling and WebRTC buffers are outside that calculation. The frame test observes 24 admissions across four peers and 48 after recovery. File and index permission remain separate.

## Reader and group costs

Use the [same fixture](../tests/integration/autonomous-test.mjs) and [accounting](../benchmarks/reader-report.mjs) as the preceding trial. In an isolated export, place the original 1.0.1 HTML at `OpenRead-1.0.1.html` for the mixed row only. The fixture checks its SHA-256. Run each command separately and retain its exit status and log. The 36% available-memory guard and the idle-viewer assertion remain enabled.

```sh
node tests/integration/autonomous-test.mjs --full --compact --loss=50 --heal > 50.log
node tests/integration/autonomous-test.mjs --full --compact --loss=70 --heal > 70.log
node tests/integration/autonomous-test.mjs --full --compact --loss=90 --heal > burst.log
node tests/integration/autonomous-test.mjs --full --compact --loss=90 --staggered --heal > stagger.log
node tests/integration/autonomous-test.mjs --mixed > mixed.log
node benchmarks/reader-report.mjs 50.log 70.log burst.log stagger.log mixed.log
```

Each row is one run. The large trials use 100 real Chrome sessions, separate survivor contexts and distinct origins for departing sessions grouped in four contexts. No Rust host participates. Two consenting copies and one opt-out are outside the scheduled cold requests. Each row includes one isolated timeout. The negative lookup and reconnection are separate. Reader control counts WS and UDP from the cold join through verification or timeout, subtracting only the verified payload. Group windows measure all participants. Gross totals are the WS and UDP counters immediately before departure and after the request series and negative control, before healing. Use nearest-rank p95. Neither a simulated population nor real machines on different networks are represented by these Chrome counts.

| Departing           | Idle listing | Verified reachable · all | Reachable ≤32 KiB | Reader p95 B | Search p95 ms reachable / all | Group window p95 B reachable / all | Gross B before → after | Healed ms |
| ------------------- | ------------ | ------------------------ | ----------------: | -----------: | ----------------------------- | ---------------------------------- | ---------------------- | --------: |
| 50 of 100           | yes          | 46/46 · 46/47            |                45 |        31756 | 848 / 850                     | 325796 / 379006                    | 15543471 → 32722667    |      1087 |
| 70 of 100           | yes          | 26/26 · 26/27            |                25 |        31936 | 799 / 801                     | 303513 / 336946                    | 14165868 → 23538908    |      4398 |
| 90 of 100 burst     | yes          | 6/6 · 6/7                |                 6 |        31871 | 794 / 10007                   | 166402 / 446582                    | 19393412 → 21961190    |      4428 |
| 90 of 100 staggered | yes          | 6/6 · 6/7                |                 6 |        32448 | 791 / 10006                   | 147751 / 355906                    | 29145354 → 32068700    |      4443 |
| 6 of 12 mixed       | yes          | 2/2 · 2/3                |                 0 |        57440 | 1293 / 10005                  | 74800 / 135413                     | 1019002 → 1598529      |         — |

During startup, two early return paths can remain eligible as the ring changes. A shared presence update can trail a signed hello by five seconds. A peer first heard through that update within six seconds gets an idle opportunity during the first eight seconds, ending on the first nonempty catalog. An explicit referral keeps priority. An unconfirmed path still earns no publishing or file rights.

The first intermediate build (`36368649`) still missed the quiet viewer's listing before the original 20 s deadline with 16 connected pairs. After accounting for the coalesced update (`907230d3`), the same unchanged fixture received the listing with 21 pairs. The final build received it with 18 pairs and 12,886 catalog bytes. The 90% wave runs in groups of four, with the quiet viewer joining in the first group. A separate staggered run connects it before the crowd. A sparse neighborhood can still miss a source. These observations do not establish a probability or guarantee.

The reader now avoids an initial empty legacy bitmap, preserves clears after nonempty routes, and sends changes to shard assignments only to peers whose masks changed. Joining, opting in or out and explicit withdrawal still send their catalog updates. In a deterministic 32-holder fixture with a single file, the number of catalog sends fell from 560 to 228 and JSON payload from 224,048 to 88,260 B. Both shard families retained two holders for each of 64 slots. All 32 peers received the subsequent withdrawal. That fixture excludes signaling and transport overhead.

At 100→50 the reader at p95 used 8,712 B WS, 5,279 B application control and 17,765 B other UDP. One of 46 reachable readers exceeded 32 KiB. Compared with the preceding 31,896 B and 386,510 B group p95, these single runs show limited movement at the reader and a smaller reachable group window. The intermediate builds recorded 45,263 and 46,000 B at the same rank with two connection attempts. Treat the variation as material.

**Mixed versions remain above budget.** The new reader used two pairs, 12,191 B WS, 17,921 B application control and 27,328 B other UDP. The legacy reader used one pair and 38,007 B total. Bitmap actions accounted for 9,045 and 7,420 B respectively. Even if all new-reader bitmap bytes were eliminated, the estimated remainder would be 48,395 B. The earlier mixed p95 was 56,941 B. The mixed reachable group window rose from 72,698 to 74,800 B. The 90% burst gross total fell from 36,317,618 to 21,961,190 B, while its reachable group window rose from 155,853 to 166,402 B. These measurements include different peer choices and timing. Keep fallback for older clients and measure further on separately authorized networks before making a wider claim.

## Build evidence

The clean `92a856b` export retained 207/207 tracked files after formatting checks, lint, 294 passing JS tests and the standalone build. HTML SHA-256 `d7e181fa80bc968ad255276c4918b6c2110d571065ac0d5eab9319e21fb42c44`. The separately exported consumer passed six Python and four Node fixture checks. With dependencies installed from its own offline lock, all non-built-in JS imports resolved inside that export. In the handoff, the new connection received the same current seal and got a null response when checked 65 ms past the first relevant signed expiry. This is a sampling time, not a bound on propagation.

The debug macOS arm64 Rust host built offline with the locked dependencies and embedded the exact 675,530-byte HTML once. Its local SHA-256 was `80c2625461fa1b60b1df3f9b0f2616104221cd8a1d826be9a8f9ff978c46746b`. The existing Python reader found the same title and ISBN, verified three pieces and 524,325 bytes, then observed withdrawal and refusal of manifest and piece requests. Both mixed-source cases (`--paired` and `--paired --alternate` in the [provider instructions](../interop/browser/README.md#standalone-provider-and-mixed-sources)) used two pieces from the browser and one from the other binding. After the browser withdrew, Rust in the first run and the separate Node source in the second each supplied all three pieces, yielding SHA-256 `171929fc88d817ab5cdbecbfdbb3545d2575b33144c1cec0afaf9c3bb28e0656` in each case.

The [ledger](peer-ledger.md) counts only the scoped local checks. No independent security approval, wide-area performance, physical device diversity, outside authorship or completed long-running study follows from this run. The existing study remains separate.
