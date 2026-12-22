# OpenRead 1.5.0 acceptance

The five milestones share one integration line. Version 1.1.0 was a working label only. The earlier acceptance-1.1 checklist and its evidence remain historical. The browser room stays on v3 and the host wire stays on v1.

One candidate, one release. Compare against [1.0.1](https://github.com/GarfDev/OpenRead/tree/7b1f4e29042cc8bcdbbb33eb33e9e3b65247226b). Keep each box open until a reproducible test exercises the integrated path on the candidate or a byte-matched input. Report the revision, fixture, denominator, rejected runs and limits. Results from research fixtures inform the design only.

## 1. Find a reachable source

- [ ] Shared rendezvous rotates across approved endpoints with overlap, bounded retries, jitter and backoff. Authenticate fresh challenges and responses. Keep the existing community and legacy peers reachable.
- [ ] Start with discovery on. Verify persistent Off, failed storage and invitation isolation through reload, reconnect and a late callback. Never add endpoints from hints.
- [ ] Lose a relay, introducer and optional Rust source. A fresh reader finds an alternative after a wrong or missing file and verifies its SHA-256. Record no-route failures separately. Count neither a relay receipt nor a pong as a file.

## 2. Search and synchronize

- [ ] Exercise cold selective lookup, signed pages, delta application against an exact base, bounded full recovery, cache eviction and reconciliation under churn. Validate Vietnamese text, ISBN, editions, pagination and mixed versions.
- [ ] Separate permission to cache metadata, serve it and replicate file bytes. Check actual signaling frames for queries, titles, digests, pages and file bytes. Search and data belong on encrypted peer channels.

## 3. Repair and withdraw

- [ ] Repair permitted index copies and authorized file replicas after loss. Test exhausted budgets, expiry and stopping during repair.
- [ ] Bind each listing to its room signer, peer, digest and generation. Check withdrawal before arrival, during use and after refresh, a different source with identical bytes, newcomer, replay, restart, partition, filtered relay and old peer. Document maximum stale exposure and what cannot be recalled.
- [ ] Verify consent survives upgrade and withdrawal survives interrupted writes. Preserve personal books and authorized pins. Check Off and storage failures without claiming durable changes that did not commit.

## 4. Bound influence and cost

- [ ] Limit per-source and aggregate parsing, signatures, requests, queued work, memory and transfers. Exercise false hints, stalls, key churn and stale replies alongside an honest source. Referrals cannot authorize publication or suppress an independent listing.
- [ ] Compare 1.0.1 and mixed peers. Report reachable success (target ≥95%), control bytes p95 (target ≤32 KiB) and search p95 (target <2 s), including misses, excluded cases, timing boundaries and the byte accounting rule.
- [ ] Separate real isolated Chrome 100 → 50 without Rust, browser ↔ Rust, and simulation through 100,000 IDs. Include recovery, opt-out and phone, tablet and desktop checks in Vietnamese and English. WAN performance remains unverified.

## 5. Interoperate

- [ ] Ship a standalone wire specification with explicit versions, capabilities, limits and fallback, a small SDK and runnable example, positive and negative vectors and an automated conformance suite. No registry publication.
- [ ] An independently implemented client follows the spec without product or SDK imports. Demonstrate actual discovery, search, download, SHA-256 verification and withdrawal.

### Browser implementation evidence

- [x] Specify the [direct browser application](../protocol/browser-wire.md) independently of the [room v3 transport](../protocol/browser-transport.md). Ship [machine-readable examples](../protocol/vectors/browser.json) for topics, discovery, identity, signaling, inline requests, bulk transfer and withdrawal. No product release number appears in negotiation.
- [x] Run the [direct reader](../interop/browser/README.md) from outside the checkout with its own offline lock and no imports from the app, SDK or Trystero. Run `npm run test:browser-wire` for five Python and three Node checks. The integration controller is [publisher-test.mjs](../interop/browser/publisher-test.mjs). It controls only the consenting publisher and forwards signaling through a transient local relay.
- [x] Demonstrate discovery through withdrawal against both browser releases below without a Rust host, founder service or catalog server. This verifies a new code path independent of the earlier native host example.
- [ ] Confirm reproducibility by an unaffiliated implementer with no prior access to the reference code. Writing independent software in a second language and testing from a clean directory establishes dependency separation. The author of the first consumer also studied the existing implementation to document it.

| Browser publisher | Standalone HTML SHA-256                                            | Observed first contact | Result    |
| ----------------- | ------------------------------------------------------------------ | ---------------------- | --------- |
| 1.5.0 candidate   | `35b6fbaaecbb908b6c2ed212f0a2c1dfd5eaa361f61785a0a422be53f60c401f` | Signed hello response  | Completed |
| 1.0.1             | `6a9ee6a8990565936f95c7449d20ad2f7a3f8670eaa16f43f5deb7aa9ec2164f` | Inbound offer          | Completed |

Each detached run used Chrome 159.0.8154.113, loopback WebSockets and a real host/host ICE association. External ICE servers were removed for isolation. With only an approved relay URL, the words `vuon doc lap` and explicit fetch/watch flags, the Python reader found “Vườn độc lập”. It requested the manifest and verified 262144 + 262144 + 37 bytes. Both whole-file digests were `171929fc88d817ab5cdbecbfdbb3545d2575b33144c1cec0afaf9c3bb28e0656`. After the publisher stopped, the reader observed removal, a fresh empty search and two explicit refusals. Losing the connection cannot satisfy the check. The relay saw nine and ten signed events respectively. No HTTP requests or tested title, filename, query or digest markers were observed. This is a limited observation, not a privacy guarantee.

A separate offline check used only the two specifications and the positive JSON examples. It reconstructed the room and inbox, event IDs, two endpoint and two user IDs, all four identity signatures and 12 inline messages (1557 bytes). It confirmed the file and bulk digests. The initial bulk example did not separately specify the transfer ID, so that check compared headers excluding the ID and verified its consistency. The revised fixture supplies all inputs. The reader suite now checks every header byte, constructs and decodes the offer, answer and candidate envelopes, and derives both fingerprint lists from example SDP. The separate check did not run a second WebRTC implementation or verify Nostr signatures. Its reviewer had earlier project experience.

This covers one-hop, single-provider, consented TXT retrieval. A common signaling route and ICE connectivity remain necessary. A different ICE stack, multi-hop interoperability, public networks and independent external implementation are unverified. The stopped review remains pending. These functional results do not close the control budget or authorize publication.

## Release

- [ ] Run clean checkout JS, Rust, browser and compatibility suites. Record independent security and QC decisions for the exact revision. Keep CommunityTURN, private evidence, credentials and labs out of the build.
- [ ] Confirm the remote baseline, ancestry, identities, messages and release state. Verify CI by SHA, all four native archives, licenses, standalone and embedded HTML, checksums and rollback before publication.
- [ ] Download and verify all six published assets and confirm Latest and the tag. No deployment or public peer test.

## Local UI check and earlier measurements

This work is on hold for release. All five acceptance decisions and the independent reviews of the integrated candidate remain open. The following checks cover the reader UI only.

Run `node scripts/build.mjs` and `node tests/integration/catalog-offline.mjs` with local dependencies and Chrome installed. The test opens a local file offline. It covers the index help, keyboard focus, language switching, a repeated query, an updated catalog, a deferred scan and clearing the field. The exported HTML must match the standalone file.

On the local changes over `d6ea883`, Chrome passed both languages and both themes at 320, 390, 768, 1024 and 1280 px. In one offline sequence (IME completion and input, two submits, equivalent case and spacing, language change, new term), catalog total updates fell from 6 to 3 and nonempty search status updates from 4 to 1. These are DOM counts. No network savings were measured.

### Saved data from `6923c21`

- The isolated Chrome 100 → 50 fixture used 51 individual contexts and 49 additional origins in four contexts. Among 46 reachable readers, all 46 verified the file. One isolated reader timed out. Search p95 from Enter to the enabled button was 1,328 ms for reachable readers and 1,329 ms including the timeout. Mixed 1.0.1 had 2/2 reachable successes and one timeout.
- Reader control counts WebSocket bytes including upgrade plus metered UDP through verification or timeout, less the file once on success. All 46 exceeded 32 KiB. The p95 reader (91) used 40,971 B WebSocket and 160,331 B UDP, less 68,510 B of file data, for 132,792 B. Of that total, 27,618 B was non-file data measured at the data channel and 64,203 B was the UDP remainder. The remainder includes transport costs and measurement differences. It cannot be attributed to duplicate UI events. Mixed reader control p95 was 58,853 B.
- A separate 100,000-ID simulation measured 1,862 ms cold search p95. Modeling the additional wait after a signed reply raised that to 2,288 ms, with 7 of 48 hits over two seconds. Both the cold path and reader budget remain open. No WAN or updated network measurements were made in the UI check.

## Integrated local candidate — 681a48a

**Hold publication.** The functional evidence below does not close the five release gates. The control budget is still over target. The interrupted review remains stopped and pending. Independent review and QC of the integrated build and release artifacts are outstanding. There is no public trial, deployment, package publication or new tag.

Source revision `681a48ad2e83de62f30855b8f5c521143ca22e71` produced a 668,683-byte standalone file, SHA-256 `35b6fbaaecbb908b6c2ed212f0a2c1dfd5eaa361f61785a0a422be53f60c401f`. Two local rebuilds matched. The macOS ARM64 debug host reports 1.5.0 and embeds that exact file once. All browser measurements below used synthetic data, Chrome 159 and loopback isolation on one computer.

1. **Discovery.** In two five-relay fixtures the initial route left after 250 ms. With only the fourth or fifth relay forwarding, the first directed frame arrived after 1,030 or 2,045 ms, respectively. The earlier measurements were 5,040 and 10,044 ms. These are single signaling observations. The separate two-hop fixture verified file bytes through an introduction and fallback with a stale negative mask. Two ten-session runs found a source outside the initial neighborhood via explicit continuation or digest lookup. Each verified a 16,777,223-byte transfer after a different member left, then checked cold re-entry and persistent Off. A restarted Rust host was found again and an interrupted 2,100,000-byte download completed with the correct SHA. Rejoining search after opt-out now resends both routing masks even when their bytes match the last advertisement.
2. **Search.** A canceled lookup no longer holds the active slot for a new term. Matches for different editions at the same supplier share a connection attempt. The six-session browser fixture applied two single-row deltas and repaired two pages after the original connection disappeared. A cold title, Vietnamese term and digest each selected one row from a five-row page. Each matching response from that page was 1,547 bytes before transport framing. Over the six sessions, 17 sync requests and answers used 1,718 + 38,862 bytes and 16 find requests and answers used 1,649 + 13,949 bytes. None of the 207 observed relay frames contained the tested markers. This observation does not rule out inference from timing or traffic volume. No book bytes were requested in this index-only fixture. With the Rust catalog withheld, folded Vietnamese and ISBN search succeeded, a different year missed and the selected 598,000-byte file verified.
3. **Consent and repair.** Publication, caching and serving started disabled. One mirror that missed a stop temporarily returned an unexpired hint. A newcomer that received the stop returned none. After delivery both omitted the withdrawn item and kept serving the independent control. See [expiry limits](../protocol/index-pages.md#limits-and-failure-modes). Separately, two readers approved file copies. A standby reader repaired after the original left. Withdrawal during a copy prevented publication despite 916,918 late RTC bytes. Reload did not restore the replica. A private 2,940-byte file saved with 1.0.1 survived an offline same-path upgrade byte-for-byte with sharing off.
4. **Resource use.** Reader control remains above the agreed budget. The two tables below distinguish real sessions from the timing model. Neither supports a WAN performance claim. Mobile, tablet and desktop viewport checks covered two languages × two themes × five widths, with no horizontal overflow. Physical devices and assistive technology were not tested.
5. **Interoperability.** The [wire v1 specification](../protocol/host-wire.md) and [SDK](../packages/sdk-js/README.md) use the existing identifiers. All 13 SDK conformance cases passed. The SDK example verified 570,000 bytes. An independent browser client without product or SDK imports discovered the same host build, used both search operations, verified 524,325 bytes across three pieces and confirmed withdrawal with a second readable file. Both the 1.0.1 reader with the 1.5 host and the 1.5 reader with the 1.0.1 host transferred verified files.

### Chrome without Rust

| Run                        | Reachable SHA | Isolated SHA | Search p95 reachable / all (ms) | Reader control p95 reachable / all (B) |
| -------------------------- | ------------: | -----------: | ------------------------------: | -------------------------------------: |
| Earlier 6923c21, 100 → 50  |         46/46 |          0/1 |                   1,328 / 1,329 |                      132,792 / 132,792 |
| 681a48a, 100 → 50          |         46/46 |          0/1 |                   1,288 / 1,787 |                        94,271 / 94,271 |
| 681a48a with 1.0.1, 12 → 6 |           2/2 |          0/1 |                  1,290 / 10,004 |                        59,329 / 59,329 |

The same compact fixture ran 100 application sessions, with 51 individual browser contexts and 49 distinct origins in four more contexts for departing participants. The original source, its rendezvous endpoint and the other departing participants left. Of 50 survivors, two had approved replicas, one remained Off and 47 were cold readers. All 46 reachable readers verified 68,510 bytes each. The isolated reader timed out at 10,004 ms. A separate missing-title check after the run produced no download button and is outside the timed population. The mixed fixture's two reachable readers included one 1.0.1 reader. Its control p95 rose from 58,853 B in the earlier mixed run. The sample is too small to infer a trend.

Use nearest rank, from Enter to enabled download or timeout. Control includes reader WebSocket bytes with upgrade and UDP from applying the invitation to verification or timeout, subtracting the file once per success. Reader 83 at p95 had 27,768 + 135,013 − 68,510 = 94,271 B. Non-file data-channel payload accounted for 15,491 B and the UDP remainder was 51,012 B. The latter includes framing and measurement differences. Only 18/46 readers stayed within 32,768 B. The 31 single-pair readers had a median of 32,350 B. The other 15 used two to four pairs. Do not drop additional negotiations, misses or the isolated reader from the reported costs. Whole-network control p95 was 375,602 B in reachable windows and 438,213 B across all windows.

Two earlier development runs stopped before the timed population because a departing participant did not see the listing. Another reached 46/46 with search p95 above three seconds. The immediate predecessor reached 44/46 with two reachable timeouts. These runs used different builds. The final build reserves one bounded retry for continuing demand after an initial response. A signed response alone cannot satisfy a search.

### Offline model and reproduction

| Synthetic workload           | First-page matches | p95 (ms) | First page over 2 s |
| ---------------------------- | -----------------: | -------: | ------------------: |
| Cold selective, signed reply |              48/48 |    1,958 |                2/48 |
| Warm selective               |              48/48 |      160 |                0/48 |
| Saturated                    |              48/48 |      160 |                0/48 |
| Cold absent                  |               0/20 |    2,470 |               20/20 |
| Warm absent                  |               0/20 |      220 |                0/20 |

`node benchmarks/text-benchmark.mjs 100000` materializes 100,000 IDs, 32 neighbors, 424 providers and 455 books. The model assumes a known roster, 20 ms successful setups and no incoming offers. It includes the first signed-return catalog wait, reduced from 470 to 140 ms. Cold p95 was 2,288 ms under the old wait. The `--plain-schedule` comparison omits this wait and gives 1,862 ms. The common title returned 455/455 after 31 continuations. CPU time was 774 ms and peak process RSS was 116.4 MiB through the modeled workload, before separate stress work. These are local Node figures, not measurements of a 100,000-browser network.

Use Node 24 and cached locked dependencies. Build with `node scripts/build.mjs` and `node packages/sdk-js/build-loopback.mjs`. Run the following only inside a loopback-only sandbox. Use a temporary copy, an absolute `OPENREAD_HOST` and disposable browser profiles.

- Run `node --test tests/{community,peer-network,providers,index-pages,replicas,swarm,sdk}.test.mjs` with shell brace expansion. Include the regression for a continuation appearing after a full five-item page. The first browser harness assumed both UI additions preceded the next sync. The corrected harness checks the same seal and zero changed rows when the cursor arrives separately.
- Run `node packages/sdk-js/example.mjs` and `node tests/integration/independent.mjs`. Use `node tests/integration/rtc-test.mjs` and `node tests/integration/rtc-text-test.mjs` for the native app path.
- Run the integration scripts `discovery-test.mjs`, `replica-test.mjs` and `catalog-offline.mjs` from the repository root. The two-hop discovery fixture instruments a separate bundle. The replica, native and capacity fixtures read the standalone file.
- Run `node tests/integration/autonomous-test.mjs --mixed` with the pinned 1.0.1 file alongside the candidate as `OpenRead-1.0.1.html`. The ordinary `--full` mode uses separate contexts. The measured compact variant, signed-page browser flow, relay replay and raw outputs are preserved in the local acceptance evidence. Compare the explicit target fields, since successful transfer alone does not certify performance.
