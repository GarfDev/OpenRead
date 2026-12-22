# OpenRead 1.1 acceptance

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
