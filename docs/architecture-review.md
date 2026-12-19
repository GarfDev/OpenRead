# Architecture review and release gates

Register revision 5 · 2026-12-19 · source baseline `4db3b08` (0.23.1)

OpenRead can keep serving a verified file after its original host leaves. Three independent conditions determine whether a **new** reader can obtain it. Someone must retain an authorized copy, both parties need a shared way to meet, and ICE must find a usable path. A search listing proves none of these. An existing transfer surviving a relay outage proves only that its established path still works.

P0 blocks acceptance of the affected milestone. P1 measures usability, performance or residual risk and needs an explicit disposition before v1. Engineering owns implementation, QA records reproducible evidence, security reviews trust boundaries, performance reviewers compare like workloads, and independent reviewers check the exact candidate before release. Record a new revision with the candidate SHA, environment, outcome and remaining gaps when a gate changes. Use synthetic books and isolated infrastructure.

## Published history

These are source revisions. A version string in a working tree does not establish release status. The history below distinguishes source changes from artifact verification.

| Version and SHA  | Decision and dependency                                                                                                                    | Acceptance evidence                                                                                                                                             | Residual risk                                                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.17.0 `b711684` | Browser and Rust exchange fresh signed presence. Preserve active transfers during discovery.                                               | Four misses followed by a fifth-host hit through both direct announcement and peer exchange. Restart rotated keys. Download SHA-256 matched.                    | A signature authenticates a session. It cannot establish honest content or future availability. The four-slot policy was superseded in 0.18.         |
| 0.18.0 `97aaabf` | Search in paced waves, fall back on stale or absent routing hints and admit work according to resources.                                   | Six concurrent Rust hosts, a late match, and 24 client instances in one browser page verified downloads. A simulated 40th volunteer was reachable.              | Cold misses can contact every source. Measured concurrency is workload evidence, never a supported ceiling.                                          |
| 0.19.0 `471bc2e` | Separate per-file tab consent and quota from personal seeding. Verify pinned name, size, pieces, digest and file screening before serving. | One source and two approved replicas served a fresh reader after source loss. Withdrawal and reload removed availability.                                       | Three is a target including the source. Multiple tabs can share one failure domain. Payload quota understates browser memory use.                    |
| 0.20.0 `277f5fe` | Optional in-memory browser TURN for new connections. Restrict HTTP Host and Origin. Gate new handshakes on resource pressure.              | Relay-only ICE selected both relay candidates and transferred 754,082 verified bytes. Bad credentials failed. Clearing settings preserved existing connections. | TURN operators observe traffic metadata. Browser origin checks cannot authenticate native HTTP clients. Resource checks race concurrent allocations. |

See [protocol behavior](../PROTOCOL.md) and [capacity measurements](capacity.md). Preserve discovery on by default in browser and Rust, honor saved opt-out and `--no-discovery`, and keep public WebRTC serving, personal sharing, file replication and private TURN independently opt-in.

## 0.21.0 · Published and verified

Commit `85c54d5` reached master. The final macOS x86-64 job completed after the initial review. All four native builds passed and all six release asset digests were verified.

- **P0 · Browser and Rust routing.** Use revision-matched hints and preserve fallback for stale, malformed, missing or saturated summaries. In the 80-host simulation a warm positive query fell from 80 requests to one. Total application traffic rose from 358,975 to 452,902 bytes. Saturated summaries and misses still reached every host. Keep late hits, cancellation and older peers in regression coverage.
- **P0 · Browser repair.** An approved standby replaced a missing source in the local test. A late reader verified the digest. Simultaneous loss, exhausted quota, mid-copy withdrawal and corrupt data remain failure cases to exercise. Repair requires a surviving source and current consent.

## 0.22.0 · Invitations, search and durable copies

Commit `7c875ee` reached master after 103 JavaScript tests and 30 Rust tests passed locally. One optional Rust test was skipped. The published release included the standalone reader and four native packages.

The changes were integrated in sequence on the 0.21 baseline. Each step kept its own acceptance checks, followed by tests on the combined standalone reader and host.

| Area and owner                              | Evidence on the candidate                                                                                                                                                                                                  | Remaining risk                                                                                                                       |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| P0 · Community signaling · Discovery and QA | An invited reader established a fresh connection after the original member and relay left. The reader chose a replacement relay and verified a 736,000-byte transfer without HTTP fallback. Saved opt-out survived reload. | New readers still need a reachable rendezvous. The invitation grants no right to publish files.                                      |
| P0 · Search more · Browser                  | Tests kept earlier editions, skipped disconnected hosts, discarded stale responses and stopped work on cancellation.                                                                                                       | Expanding a search exposes the query to more hosts and volunteers. Keep the notice beside the action.                                |
| P0 · Durable copies · Rust and storage      | Two approved copies survived source loss, restart and rescan. Tests verified piece and file hashes, quota enforcement, withdrawal, same-size corruption and an unchanged personal share.                                   | A digest establishes content identity. Redistribution requires explicit permission, and the cache must stay separate from the share. |
| P0 · Reader workflow · UX and QA            | At 320 × 640 the first download button in an expanded group ended at 598 px in Vietnamese and 601 px in English. All 360 emulated views fit horizontally. Recovery after source loss preserved the selected digest.        | Device emulation leaves physical touch, keyboard and browser differences to check.                                                   |

## 0.23.0 · Directory identity and compact routing

Commit `379a52b` pinned reads to the original share directory and added a compact marker for completely saturated routing summaries. The [host](../host/src/library.rs) checks directory identity and rejects changed files. After replacing a share, operators must review it and restart the host. A stale listing can survive until the next scan.

Compact routing requires support at both ends. The [80-host simulation](capacity.md#saturated-routing-in-023) reduced routing traffic from 89,360 to 7,600 bytes. Saturation still requires searching every eligible host on a miss. Preserve fallback for older clients, stale revisions and missing hints.

## 0.23.1 · Full ICE readers

The 0.23.1 change on master (`4db3b08`) fixed [data channel setup](../host/src/rtc.rs) for a reader whose first channel uses SCTP stream ID 1. The host still accepts one application channel with the existing label. Run `cargo test --locked --manifest-path host/Cargo.toml full_ice_reader_can_open_the_first_data_channel` to check both endpoints on loopback. Opening a channel alone cannot establish that search, transfer and recovery work across versions.

## 0.23.2 · Source layout

The [browser build](../README.md#build-from-source) reads the template and modules from `src/`. The standalone file stays at the repository root. Verify that regenerating the scanner and rebuilding the browser preserve the checked-in files, then check that each host embeds the same HTML. Run the integration tests from the repository root.

## Community TURN is a separate project

Community TURN is outside OpenRead core and is not a prerequisite for OpenRead v1. OpenRead provides direct WebRTC and an optional [private TURN configuration](usage.md#optional-turn-relay) for new browser connections. A community signaling relay helps peers meet. It does not authorize a TURN allocation.

Any future integration needs a separate security decision. Require explicit enrollment, independent verification of reciprocal service, isolated relay credentials and processes, pair-only forwarding, enforceable quotas and prompt revocation. No core release grants approval to operate that service.

## Outstanding before v1

1. **P0 · Security and privacy.** Security reviewers must check the [discovery and storage boundaries](../SECURITY.md) on the candidate. Keep discovery on by default, honor browser opt-out across reloads and Rust `--no-discovery`. Verify that discovery never enables `--p2p`, file sharing or replication. Check withdrawal, directory replacement, untrusted input, screening and resource pressure. Test direct WebRTC and optional private TURN separately. Keep TURN credentials out of persistent storage, signaling and logs.
2. **P0 · Compatibility and resilience.** Run a clean candidate against older HTML and native hosts, including peers without optional capabilities. Exercise signaling loss separately from complete restarts, interrupted transfers, disk and memory pressure, stale hints and invalid payloads. Require digest equality, clear failure with retry, preserved opt-outs, bounded pending work, and recovery after pressure clears. Record supported browser and OS combinations and any untested ones.
3. **P1 · Performance and UX.** Compare cold and warm time to a usable result, verified completion, bytes, CPU, memory and open descriptors under the same workload. Include a saturated large catalog, offline sources and churn. In English and Vietnamese, check keyboard and narrow-screen access from first open through search, edition comparison, download, retry and explicit sharing or withdrawal. Report task success, retries and time to completion alongside screenshots. A faster first hit can hide slower misses or higher total traffic.
4. **P0 · Release owner and independent review.** Tie the test matrix, dependency review, standalone HTML, four native packages and verified checksums to one immutable candidate. Record remaining limitations and rollback compatibility. Keep unverified features closed and leave the v1 gate open until mandatory evidence is complete.
