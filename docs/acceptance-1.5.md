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
