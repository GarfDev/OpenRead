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

## Mixed startup comparison

On the unchanged reader at `deab8a2`, two diagnostic runs showed reader 8 initiating a connection to the only signed responder at 341 and 344 ms. Peer 7 running 1.0.1 independently sent a directed ping at 455 and 454 ms, before announcing itself. Both responders had the file. The second pair carried setup traffic even though one copy sufficed. These diagnostic runs used extra signaling logs and are excluded from both measured arms.

Waiting until 550 ms from join for a lone signed responder still gave two double connections in six reachable requests. In `627328f`, the first inbound ping or offer also gets one 300 ms window for a catalog to arrive before an ordinary outbound dial. Inbound processing and explicit referrals continue immediately. This can delay a useful second source. If the query is still unresolved, the reader now makes the first scheduled signed retry at 15 s on an approved relay even with an active neighbor. Subsequent retries still require disconnection. No legacy wire changes.

Chrome 159.0.8154.113, loopback only, no Rust host. Each row pools three 12→6 runs. Each run left two approved copies, one Off profile, two reachable cold readers and one isolated reader. Mixed rooms used one current and one 1.0.1 cold reader. The measured app changed for all current participants. Each row had 6/6 correct SHA-256 downloads of 68,510 bytes, zero reachable misses and three expected isolated timeouts. Each run also checked a connected missing title separately and kept Off. Nearest-rank p95 is the maximum at these sample sizes.

| Room and build | Two pairs | ≤32 KiB | Reader p95 B | Group p95 B | Enter to result p95 ms | Join to SHA p95 ms |
| -------------- | --------: | ------: | -----------: | ----------: | ---------------------: | -----------------: |
| Mixed, deab8a2 |       2/6 |     0/6 |       57,339 |      76,746 |                    790 |              1,034 |
| Mixed, 627328f |       0/6 |     1/6 |       42,195 |      69,848 |                    832 |              1,061 |
| Same, deab8a2  |       0/6 |     6/6 |       31,356 |      45,924 |                    792 |              1,078 |
| Same, 627328f  |       0/6 |     6/6 |       31,412 |      46,465 |                    786 |              1,041 |

These are reachable request windows. Reader and group costs count WS and UDP, subtracting the file once per verified download. The group includes concurrent traffic from other profiles. Isolated requests spent 3,595 B per reader with no payload and ran to the 10 s search deadline. Including them gives 6/9 verified in each arm.

| Room and build | Six readers B | Six group windows B | Nine group windows B | Nine group p95 B | Gross group B before departures → end, summed over three runs |
| -------------- | ------------: | ------------------: | -------------------: | ---------------: | ------------------------------------------------------------: |
| Mixed, deab8a2 |       275,920 |             392,459 |              828,996 |          165,837 |                                         3,358,268 → 4,920,647 |
| Mixed, 627328f |       233,032 |             352,759 |              877,664 |          187,702 |                                         2,080,084 → 3,646,348 |
| Same, deab8a2  |       185,798 |             246,441 |              617,163 |          133,146 |                                         1,827,354 → 3,048,562 |
| Same, 627328f  |       187,344 |             256,465 |              621,044 |          126,847 |                                         1,715,657 → 2,913,983 |

Gross counters include payloads and work outside timed queries. The mixed room saved 42,888 B across reachable readers, while isolated group windows grew from 436,537 to 524,905 B. There is no demonstrated reduction across all nine windows. Timing, background traffic and which source answers vary. The older 57,440 B observation and 100→50 run remain separate.

In the mixed room the three current readers went from 57,339 to 38,314 B p95. The unchanged 1.0.1 readers went from 42,118 to 42,195 B. Even with one pair, the latter maximum comprised 7,965 B WS, 15,809 B application control (10,600 B of routing actions) and 18,421 B other UDP. All three legacy readers used at least 41,777 B. These observed costs exceed the budget and do not establish a protocol minimum.

**Recovery.** With one connected neighbor holding an unrelated title, restoring the other route nine seconds into a search previously left the query pending through a further 20 s timeout on the intermediate inbound-window build. The final reader found the item after 16,327 ms with a current neighbor and 15,823 ms with a legacy neighbor, including the outage. After that neighbor left, both runs verified 336,000 bytes and observed withdrawal from one source to zero. A separate ten-profile Search more test verified 16,777,223 bytes during departure, fresh entry and persistent Off. An earlier intermediate run timed out on fresh entry after the correct SHA. Its cause remains unconfirmed.

## Split catalog search

[The split test](../tests/integration/split-search.mjs) at `6a9e2fb` used the same HTML as `627328f` and two local Rust processes with 10,000 synthetic TXT files each. Chrome discovered them via the private relay with no host addresses entered. A passive DataChannel observer recorded three selective lookup replies, each after just one catalog page. The folded Vietnamese query found the expected digest on A, ISBN-10 normalized to 9780140328721 found a unique digest on B, and the removed 2022 edition returned no result on B after restart.

The initial 400 catalog pages carried up to 50 entries apiece. Disconnecting B reduced 20,000 items to 10,000. Removing two files there and bringing it back yielded 19,998. Removing one more on live A yielded 19,997. Rejoin and live refresh each delivered another 200 pages. The 800 page bodies totaled 5,267,729 bytes before framing.

All 13 UI checks matched the complete expected digest lists, including two misses, decomposed Vietnamese, folded author, year and both ISBN formats. The common term spanned three reader pages at 220 hits, then 110, 219 and 218 through the changes. The reader paginated merged local listings. Cold host lookup remains bounded to 50 results per host. The separate two-million-title FTS5 test used one index. Neither check demonstrates distributed search across millions of titles or independent networks.

## Reproduce both follow-ups

Use a disposable export with cached dependencies, Chrome and the macOS loopback profile. Keep the original checkout and study outputs separate. From the project root after installing offline dependencies, run the following. Each export can resolve the root node_modules.

```sh
set -eu
root="$PWD"
mkdir -p "$root/release"
out="$(mktemp -d "$root/release/paired.XXXXXX")"
git show 7b1f4e2:OpenRead.html > "$out/OpenRead-1.0.1.html"
for rev in deab8a2 627328f; do
  mkdir "$out/$rev"
  git archive 6a9e2fb | tar -x -C "$out/$rev"
  git show "${rev}:OpenRead.html" > "$out/$rev/OpenRead.html"
  cp "$out/OpenRead-1.0.1.html" "$out/$rev/"
  cd "$out/$rev"
  for mode in mixed same; do
    set --
    if [ "$mode" = mixed ]; then set -- --mixed; fi
    for n in 1 2 3; do
      sandbox-exec -f tests/fixtures/loopback.sb node tests/integration/autonomous-test.mjs "$@" > "$mode$n.log" 2>&1
    done
    node benchmarks/reader-report.mjs --pool "$mode"*.log
  done
  cd "$root"
done
cd "$out/627328f"
export CARGO_TARGET_DIR="$out/native"
export OPENREAD_HOST="$CARGO_TARGET_DIR/debug/openread-host"
cargo build --offline --locked --manifest-path apps/host/Cargo.toml -j2
sandbox-exec -f tests/fixtures/loopback.sb node tests/integration/rejoin-search.mjs
sandbox-exec -f tests/fixtures/loopback.sb node tests/integration/rejoin-search.mjs --mixed
sandbox-exec -f tests/fixtures/loopback.sb node tests/integration/sparse-test.mjs --more
sandbox-exec -f tests/fixtures/loopback.sb node tests/integration/split-search.mjs
```

The original local transcripts and checksums are in `release/openread-v1-evidence/unified-peer/owner/paired/`. The branch HTML SHA-256 is `76aad7ba6e0047003dcb3d0d42cfce5cfa69ff127a494731ecfc7bfa8c7a5aee`. The isolated debug host embedded that HTML exactly once.
