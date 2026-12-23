# OpenRead direct browser peer protocol

[Unified Peer Protocol 1](unified.md) adds direct `lookup` when the serving endpoint advertises numeric `upp: 1`. Existing clients continue to use their original binding.

This document defines the **direct reader profile**. A reader can enter an existing public-format room through an agreed relay, search a willing publisher, fetch verified bytes and observe withdrawal. It needs no catalog server, host API, OpenRead code, Trystero installation or SDK. Implement both the application rules below and [the WebRTC binding](browser-transport.md) to talk to existing browsers. The [fixtures](vectors/browser.json) are normative byte examples.

“Must” marks a requirement. “May” marks an option. Document conformance as a direct reader. There is no on-wire registration or profile string. Cross-peer routing, introductions, page replication, provider records, partial seeding, private rooms and the native RTC service are distinct optional profiles. A direct reader cannot claim network-wide search.

## Contracts and versions

| Layer             | Discriminator                                                                    | Negotiation                                                                    |
| ----------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Room              | application ID `openread-p2p-v3`, room ID `community`                            | Match the identical pair at bootstrap. No per-product version field.           |
| Carrier           | action wire byte 3, identity transcript v2                                       | Both sides must accept this binding. Close on mismatch.                        |
| Direct catalog    | `items` is an array                                                              | Exchange snapshots. Only advertise capabilities actually implemented.          |
| Direct queries    | `volunteer:true` in a compact catalog                                            | Allows a direct `find`. Otherwise filter the snapshot locally.                 |
| Optional profiles | `indexVersion:1`, `textVersion:1`, `providers:1`, `indexPages:1`, `sparseMask:1` | Unknown or missing capabilities are unavailable. Never infer one from another. |

Application versions 1.0.1, 1.5.0 and 1.6.0-rc.1 speak this profile. Product releases do not change these identifiers. The Rust host's `openread-rtc-v1` is a separate binding with different message shapes. Do not send a native request to a browser.

## Application rules

An association carries ordered named messages, requests and correlated results between two peers. Message boundaries, authentication and correlation belong to the binding. On disconnect forget outstanding requests and mark that source offline. Never attach an old response to a new association. No errors or missing responses count as a verified file.

State sequence for one reader and one publisher:

1. **Disabled → discovering.** Only contact endpoints allowed by local configuration. A private invitation limits discovery to its approved route. Persist an explicit Off selection, stop existing work and do not fall back to public discovery. Entering the network conveys no permission to publish a book.
2. **Discovering → ready.** Complete the carrier handshake in both directions. On timeout leave and retry another approved candidate with bounded backoff. A relay receipt, presence, handshake or peer ping alone proves no holdings.
3. **Ready → listed.** Both endpoints send a `catalog` message on activation. Send a replacement snapshot on every change to listings or advertised capabilities. A minimal reader with no shared files sends exactly `{"books":[],"items":[],"largeFiles":true,"wanted":""}` if it understands the large-file schema. It may impose a smaller local download cap. A receiver replaces that peer's entire snapshot atomically. Never publish an intermediate parse or retain deleted entries as live. When an older sender omits `items`, use full manifests in `books` and optional `extra`, or decline that association. Without `largeFiles:true` keep outgoing files at or below 20 MiB.
4. **Listed → selected.** Use a local match or an explicit request to a willing peer. Confirm the selected digest and size against a current direct listing from that same peer. A result from any other path is a hint. Pin the selected ID, filename and size. A changed name requires fresh selection. Absence, a wrong edition or loss of that source permits trying a different willing peer.
5. **Selected → fetching → verified.** Obtain explicit approval to fetch. Request the manifest, then pieces. Recheck that the listing is current before accepting each reply. Deliver bytes only after all checks below. If the listing disappears while fetching, discard late replies from that association. A new provider must independently confirm the listing. Reuse intact pieces only against the same ordered part digests.
6. **Withdrawal.** Stop serving immediately on loss of permission. Announce a new catalog omitting the item, including an empty snapshot when the last item is removed. Subsequent direct searches must omit it. Manifest and piece requests must fail. Withdrawal is scoped to that source, never an instruction to remove another source's identical file or the reader's personal copy. Lost peers can miss updates. Reconnect with a fresh snapshot. Withdrawal cannot recall data already delivered.

A compact snapshot is complete for direct sharing on that association. It is not page one of an unbounded listing. A publisher must restrict leaf results to its current shared set and announce a changed set promptly. The limit is 50 listings, with at most 20 matches in one reply. There is no direct catalog cursor or separate action to promote a search hit to a listing. If a hit is absent or differs from the snapshot, a reader may show an unconfirmed hint but must not request the file on that basis. Wait for a matching replacement catalog and repeat selection, try another independently confirmed source or report no direct source. A manifest is not an override.

### Values

JSON uses UTF-8 without a BOM. Lengths below are bytes unless noted. One MiB is 1,048,576 bytes. A digest is 64 lowercase hex characters for SHA-256 of the exact bytes. File content is never Unicode-normalized.

- A summary has `id`, `name` and `size`. Size is an integer from 1 through 262144000. An optional display `title` is at most 160 UTF-16 units. Optional `genre` and `published` are display labels, the latter an empty string or calendar date YYYY-MM-DD. Optional `edition` is a JSON object of at most 380 UTF-8 bytes with optional `author`, `originalTitle`, `publisher` (title limit), `year` (integer 1–9999), `language` (two or three lowercase letters with an optional hyphen and 2–8 alphanumerics) and `isbn` (valid ISBN-13). Missing labels are empty. Never treat labels as markup, filenames as paths or a digest as a license.
- Use simple filenames for interchange. A stem of 1–180 UTF-16 units precedes a dot and one of TXT, EPUB, PDF, MD, FB2, MOBI, AZW, AZW3, DJVU, DJV, CBZ, RTF, DOCX, ODT, case insensitive. Reject separators, control or direction-changing characters, leading dots or spaces and embedded executable extensions. Readers may restrict formats further. A safe minimal subset is ASCII letters, digits, hyphen and underscore followed by `.txt`. A reader need not execute, display or persist any received content.
- A compact catalog carries `books:[]`, `items` of at most 50 distinct summaries, `wanted` (empty or an active digest visible to that peer) and optional capabilities. Maximum 4 MiB. A minimal nonsharing reader uses empty `wanted`. Never respond to an unknown action by granting sharing rights.
- A manifest is a summary plus `parts`, an ordered array of exactly ceil(size / 262144) digests (1–1000). Each digest covers one consecutive piece. All but the last piece are exactly 262144 bytes. The last is the remaining length, including a full piece at an exact multiple. The whole-file digest covers the concatenated bytes, not a concatenation of hashes.

### Operations

| Action     | Semantics | Request payload                                     | Success payload                     |
| ---------- | --------- | --------------------------------------------------- | ----------------------------------- |
| `catalog`  | message   | JSON snapshot as above                              | no response                         |
| `find`     | request   | JSON `{"query":"vuon","leaf":true}`, ≤1536          | JSON array of ≤20 summaries, ≤32768 |
| `manifest` | request   | **raw UTF-8 text** containing just the digest, ≤256 | one JSON manifest, ≤98304           |
| `piece`    | request   | JSON `{"id":"…","index":0}`, ≤256                   | binary bytes of one piece, ≤262144  |

Replace the ellipsis with the full digest. A request carries its correlation ID in binding metadata, never inside this JSON. The direct profile always uses boolean `leaf:true` to ask for the recipient's own shared catalog. An empty array can also mean refusal or rate limiting. A responder must never substitute a different book. Unknown extensions may be ignored. Missing manifests, denied uploads and unavailable pieces are request failures. A timeout only ends that attempt.

Search strings are 3–192 Unicode code points and at most 384 UTF-16 units. Match a lowercase digest exactly. For a whole valid ISBN-10 or ISBN-13, strip spaces and hyphens and use the equivalent ISBN-13 with its check digit. Otherwise lowercase, decompose to NFD, map đ to d, remove consecutive U+0300, 0301, 0302, 0303, 0306, 0309, 031B and 0323 marks immediately following a, e, i, o, u or y, then compose to NFC. Split on whitespace. Each distinct term must be a substring of the similarly folded newline-joined filename, title, author, original title, ISBN, publisher, language and decimal year. For example `vuon nguyen` matches title `Vườn` and author `Nguyễn`. Independently recheck remote matches. Only send a query to a peer with the user's discovery permission. A direct query exposes its text to that peer.

Wait at least 300 ms after the previous reply before another search to the same peer. Use a four-second search deadline and 12 seconds per manifest or piece. At most four pieces may be in flight per reader. Serial fetching suffices. The reference service admits up to 64 searches per second across the room, up to 128 file requests per second per peer and 512 in aggregate. Lower local budgets are permitted. Never spin on a refusal. Keep index publication, cache storage, serving cached records, file sharing and retaining a file as separate decisions. No permission follows from a hit, hint or download.

### Minimal transcript

After mutual readiness the reader publishes its empty snapshot. The publisher sends one summary for `a.txt`, size 3 and ID `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad` with `volunteer:true`. A direct `find` for `a.txt` returns an array containing that summary. The manifest has one part equal to the file ID. Piece zero is hex `616263`. A later empty catalog removes that source. A fresh `find` returns `[]` and each file action now fails. This sequence is encoded in the fixtures. It requires no introduction, registry, database or optional index extension.
