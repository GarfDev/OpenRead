# OpenRead wire protocol v3

Browsers use Trystero with Nostr signaling, app ID `openread-p2p-v3` and public room `community`. Anyone can join without a stable identity. WebRTC carries control messages and file bytes. OpenRead configures no TURN fallback.

## Identity and discovery

| Manifest field       | Meaning                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `name`               | Display name. Different filenames can identify the same bytes.                                      |
| `size`               | File length in bytes                                                                                |
| `id`                 | Lowercase SHA-256 hex digest of the file                                                            |
| `parts`              | Lowercase SHA-256 hex digests of consecutive 262,144-byte pieces. The final piece can be shorter.   |
| `genre`, `published` | Optional contributor labels from [library.js](library.js) and the edition date in YYYY-MM-DD format |

Complete and partial manifests can include unverified labels. Invalid values become empty. Local labels take priority, followed by the first nonempty value for a matching manifest. Labels do not affect identity or scheduling.

The catalog action sends a snapshot on connection, seed changes and download transitions. Each legacy snapshot has at most 50 full manifests in `books`, an empty string or the active file ID in `wanted`, and optional `partial` with a manifest in `book` and a string `have` of one 0 or 1 per piece. A partial source is not counted as a full seed. The active file ID is visible to connected peers even if the downloader opts out of seeding.

Version 0.6 adds optional fields `extra` and `extraPartial` for formats beyond EPUB, PDF and TXT so earlier readers can still accept the legacy list. The combined limit is 50 full entries. Genre values stay stable on the wire, independent of the display language.

Version 0.13 advertises `largeFiles: true` on the existing catalog action. Until a peer advertises support it receives only entries up to 20 MiB. Capable peers can exchange files up to 250 MiB, with at most 1,000 hashes per manifest and 4 MiB per snapshot. The 50-entry limit applies to the combined browser announcement.

Version 0.14 sends `books: []`, `largeFiles: true`, `wanted` and up to 50 `items` containing name, size, digest and optional classification. A legacy snapshot without `items` triggers a compatible full snapshot. The `manifest` request takes a digest and returns one complete, explicitly shared manifest (96 KiB maximum). A listing is only a source hint. The receiver pins the selected name, size and ID, checks the manifest structure and verifies all pieces and the complete file.

### Volunteer discovery

Only a tab that opts in advertises `volunteer: true`. A `find` request carries `{query, leaf}`. The first hop asks at most three volunteers other than the sender with `leaf: true`. Leaf responders search only their own shared files. Each response has at most 20 summaries and 32 KiB. The requester contacts up to three volunteers, merges by ID and keeps at most 20 extra results. Requests have 4 s and 1.8 s deadlines respectively. The client limits each requesting peer to one request per action per 300 ms. Remote software can ignore these conventions or record queries.

An `intro` request carries `{id, leaf}` and follows the same two-level rule, targeting one volunteer advertising that file. The seeder returns a random UUID ticket. Both endpoints use the ticket for a two-seat password-protected Trystero room, with only manifest and piece actions for that ID. The intermediary knows the ticket. Treat all endpoints as untrusted. The seeder permits two temporary rooms and closes idle rooms after 60 s. Opting out closes incoming rooms. No files or pieces pass through the intermediary.

Legacy peers can send a compact have update with `id` and `mask`, coalescing changes over 120 ms. It only updates a known partial manifest for the same peer and file. Leaving drops that peer's availability. Catalog rows may remain visible without a live source until reload.

## Piece exchange

The piece request carries `id` and a zero-based integer `index`. Its response is binary, up to 256 KiB. Starting in 0.12, a peer only serves opted-in complete files after local content checks. It can consume legacy partial announcements but never sends partial manifests, have updates or partial bytes. The manifest remains pinned for a transfer. The scheduler ignores other manifests with conflicting lengths or part hashes.

The client schedules up to four distinct pieces concurrently. The fewest available sources wins, with randomized ties. Prefer less busy peers, then partial sources to spare full seeds. A wrong length or hash excludes a source for the current download. Transport failures and 12-second timeouts have a five-second cooldown. Without a usable source the app keeps verified pieces in memory and waits for catalog updates, piece notifications, a retry deadline, tab resumption or cancellation.

Only checked bytes enter the local progress mask. The final digest and local content checks must pass before saving or seeding a complete copy. A digest from an untrusted peer is not an authenticated statement about the publisher. An attacker can advertise a consistent set of per-piece hashes with a false whole-file digest. Verify trusted digests independently.

## Reload recovery

An active tab keeps its manifest, opt-in flag, start time and random transfer token in session storage. IndexedDB holds each verified piece under the start time, token and piece index in a separate database. On reload, the tab validates the manifest and rechecks every saved piece against its pinned SHA-256 before using it. Missing or damaged pieces are requested again. A cached complete file takes precedence. Recovery requires the same browser session and surviving storage.

On completion or cancellation the client drops its session record and requests deletion of its partial pieces. A new visit prunes abandoned records whose start time is more than 24 hours old. Closing or force-quitting the browser may prevent cleanup until a future visit. A storage failure leaves an in-memory transfer usable while the tab remains open.

The client applies the same [file checks](SECURITY.md#file-screening) after recovery. Failed checks prevent download and seeding. Older clients may still transmit unsafe files.

## Optional web seed protocol v2

- `GET /openread/v2/catalog` and `GET /openread/v2/catalog/{page}` use v1 page numbering, revision and ETag semantics. Version 2 omits `wanted` and returns only `name`, `id` and `size` for up to 50 entries. The browser loads page zero automatically and one more page per explicit request. A 404 or 405 on the initial v2 probe enables v1 fallback.
- `POST /openread/v2/search` takes a UTF-8 plain text body, limited to 1,024 bytes and 3–192 characters after trimming and lowercasing. It matches a literal filename substring or an exact 64-character hex digest, returning `{version:2,revision,books}` with up to 50 summaries. No user-supplied FTS syntax runs. At most four searches can be in flight. A busy host returns 503. The browser ignores stale results and clears its 12-query cache on a revision change or disconnect.
- `GET /openread/v2/manifest/{id}` returns the full manifest for one selected file. The browser limits each v2 response to 96 KiB. Requests for pieces still use v1. A resumed download can locate its provider by submitting its pinned digest even when the file is outside the loaded pages.

## Optional web seed protocol v1

A web seed is an independent read-only source. Browsers check their own HTTPS origin and up to five manually configured origins. HTTP is supported for loopback testing. No host URLs are learned from peers. There is no registry or mandatory host.

- `GET /openread/v1/catalog` returns the first page. `GET /openread/v1/catalog/{page}` accepts a zero-based page number. An out-of-range page returns 404. Pages contain at most 50 full manifests in ascending content ID order. The host has no fixed total count limit.
- A response has the form `{"version":1,"books":[...],"wanted":"","page":0,"pages":2,"revision":"<sha256>"}`. Each page has its own ETag. All pages share a revision computed from the ordered IDs and filenames. Empty catalogs have one empty page. A v1 host without pagination fields is treated as a single page.
- The browser accepts at most 4 MiB per decoded page. A batch stops after 10 pages or after a page brings the batch to at least 8 MiB. Further batches require a user action. A changed revision, duplicate ID or inconsistent page sequence during a batch invalidates the batch. Only local page numbers are appended to the configured origin.
- `GET /openread/v1/pieces/{sha256}/{index}` returns raw bytes for a zero-based index, at most 262,144 bytes. The final piece can be shorter. Unknown, changed and missing pieces return 404. Busy hosts may return 503. The client applies the same pinned piece and whole-file hash checks as for WebRTC.
- Catalog refreshes normally occur every 30 seconds. Requests omit credentials, refuse redirects and time out after 12 seconds. An unavailable source can return on a later poll. Removing a configured origin cancels its pending requests. The origin that serves the page is checked automatically.
- `GET /` serves the browser app, `GET /OpenRead.html` downloads the same bytes and `GET /healthz` tests HTTP liveness.
