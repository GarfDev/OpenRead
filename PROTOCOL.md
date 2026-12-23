# OpenRead peer protocols

[Unified Peer Protocol 1](protocol/unified.md) adds direct `lookup` when the serving endpoint advertises numeric `upp: 1`. Existing clients continue to use their original binding.

For the shared assignment rules, wire examples, scopes and consent semantics see [volunteer interoperability](protocol/routing.md). Capacity can reduce a volunteer's share. It never increases authority.

## Implement a compatible peer

Start with the [standalone specifications and test vectors](protocol/README.md). This guide connects those contracts to the reference implementations and their optional features.

- **Browser reader.** Follow the normative [application profile](protocol/browser-wire.md) and [signaling, channel and frame binding](protocol/browser-transport.md). Check your bytes against the [fixtures](protocol/vectors/browser.json) before trying the [standalone consumer](interop/browser/README.md).
- **Native host reader.** Use the separate [host wire v1](protocol/host-wire.md). Its catalog and request envelopes differ from browser room v3. The [JavaScript SDK](packages/sdk-js/README.md) implements discovery, negotiation, ping, search and verified download. Run `node --test packages/sdk-js/conformance.test.mjs` offline. The [independent client](tests/integration/independent.mjs) and [RTC reader](interop/browser/native.mjs) exercise a real Rust host without the SDK. Run only in a loopback sandbox with `OPENREAD_HOST` pointing to the test binary.
- **Optional extensions.** This guide describes the broader client, including introductions, page exchange and replication. The direct reader does not require them.

Choose by wire identifier and negotiated capabilities. Application release numbers are independent of these contracts.

Browsers use Trystero with Nostr signaling, app ID `openread-p2p-v3` and public room `community`. Anyone can join without a stable identity. WebRTC carries control messages and file bytes. TURN defaults off. The browser may add one user-supplied ICE server to new community, introduction and Rust connections. Credentials remain in the tab and never form part of the signaling protocol. Existing connections keep their original ICE configuration.

The browser room stays on v3. The [native host RTC wire](protocol/host-wire.md) stays on v1. The 1.6.0-rc.1 source candidate retains the optional browser capabilities introduced in 1.5.0.

## Signed rendezvous and expiry

Sort the unique approved relay URLs. For UTC slot `floor(epochMillis / 5000)` start at the slot modulo the list length and take two consecutive entries cyclically, or three during expansion or failure. During the first five seconds of an unmet search with no live peers, add at most one approved relay per elapsed second up to five. Resume the ordinary window after that sweep. Keep overlap for handoff and outstanding negotiations. An invitation still uses only its approved relay. Nostr subscriptions carry the existing Trystero root and directed topics as `x` tags. The event kind is 20000 plus the unsigned FNV-1a 32-bit hash of the topic modulo 10000.

A new signed root hello has `peerId`, `hello: true` and nonce `or1:` followed by 24 ASCII alphanumerics. A directed reply contains exactly `peerId` and `response` equal to the signed challenge event ID. Verify each signature, topic, route, kind and subscription. Require both timestamps within five seconds behind and two seconds ahead, a different signer from self, and a matching signer for a known responder. An ACK or response is never evidence of a book. Older root announcements still work. An established peer can defer dialing so a new peer can connect first. On a new subscription, a quiet reader may repeat its hello once. A signed response defers that retry until the first catalog has had a chance to arrive. Only continuing demand uses the deferred retry. An extra hello contains no search term. After a successful first outbound connection to a responder, the current browser allows 300 ms for its catalog before expanding again. When a single signed responder is known, the initial dial can wait until 550 ms from join. An unresolved query can repeat the hello on an approved relay at 15 seconds even with a live neighbor. This scheduling choice does not change the wire protocol or the timeout of an outstanding offer.

With `sparseMask: 1` a peer accepts either the original 1024-byte routing bitmap or a shorter byte sequence starting with 1, then strictly increasing triples of two-byte big-endian byte index and a nonzero byte value. Fill unlisted bytes with zero. This applies to both routing actions. Use full masks with old peers.

[Page protocol v1](protocol/index-pages.md) defines selective search, synchronization and opt-in repair. An origin allowing metadata caching may publish an opaque NIP-01 event to the same approved relays on withdrawal. Kind 30478, empty content, tags in order `[["d",tag],["t","openread-stop-v1"],["expiration",String(created_at+60)]]`. The tag is the lowercase event hash of the NIP-01 serialization `[0,providerKey,0,30478,[],positiveSignature]` for a particular live 20747 proof. Verify the notice signature with that provider key. Never derive this tag from the book digest. Reject matching hints even if a valid stop arrives first. A stop for a different signature has no authority. Refresh at 30 seconds means several proofs may need stops. Repeat outstanding notices during handoff until expiry while the room stays open. No public lookup by title, query or digest.

Hold negative RTC sequence floors for the signer, peer and digest across lookups. Check them again after connecting. On overflow ignore hints from the affected signer or directory for one lease plus skew. Fall back to live sources. A missed notice can leave a stale hint until expiry. Consistency across partitions and permanent deletion of someone else's copy are outside this protocol.

## Neighbor selection

Version 0.24 keeps the community room, action names and two-party introduction rooms. Only the choice of which community announcements to act on changes. Browsers order the current set of ephemeral peer IDs lexicographically, including their own ID. They prefer neighbors at offsets of one, two, four and successive powers of two in both directions up to half the ring. With the same view, even adjacent links alone connect the ring. Views can differ as peers arrive and leave. Once a browser has as many healthy links as preferred neighbors, it only initiates missing adjacent links while idle. This keeps shifts in distant ranks from prompting another round of offers after every arrival.

Relays need not retain announcements. A new client can include a random nonce and `hello: true` alongside `peerId` in signed room presence. Peers coalesce replies and never answer a reply with another presence. Directed offers, answers, control and candidates bypass idle selection. New browsers check the subscription, topic, event kind, timestamp, signature and replay ID before accepting presence. Signature work has separate budgets of 64 root and 128 directed events per second across all relays. Bursts can cause missed announcements. A presence key does not certify ownership of the advertised peer ID.

Initial selection affects new attempts. A valid directed offer can still arrive from an older client or a peer with a different view. Trystero handles the direct negotiation. Each established connection still terminates at the peer that sends the application messages. Introductions still create separate ticket rooms.

After searching connected sources, the browser can expand on a miss. **Search more** records the matching digests per source for that query. A new match or a new provider of an existing match can end expansion. Repeating a previous listing does not count. Clearing or changing the query cancels its expansion. A download waiting for pieces may independently request more sources until it makes progress. No search term, requested digest or file content belongs in a room announcement.

## Identity and discovery

| Manifest field       | Meaning                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------ |
| `name`               | Original filename for format checks and downloads. Different filenames can identify the same bytes.          |
| `title`              | Optional display title, at most 160 UTF-16 units. The fallback is the filename without the last extension.   |
| `edition`            | Optional public metadata object described below.                                                             |
| `size`               | File length in bytes                                                                                         |
| `id`                 | Lowercase SHA-256 hex digest of the file                                                                     |
| `parts`              | Lowercase SHA-256 hex digests of consecutive 262,144-byte pieces. The final piece can be shorter.            |
| `genre`, `published` | Optional contributor labels from [library.js](apps/web/library.js) and the edition date in YYYY-MM-DD format |

Complete and partial manifests can include unverified labels. Invalid values become empty. Local labels take priority, followed by the first nonempty value for a matching manifest. Labels do not affect identity or scheduling.

The catalog action sends a snapshot on connection, seed changes and download transitions. Each legacy snapshot has at most 50 full manifests in `books`, an empty string or the active file ID in `wanted`, and optional `partial` with a manifest in `book` and a string `have` of one 0 or 1 per piece. A partial source is not counted as a full seed. The active file ID is visible to connected peers even if the downloader opts out of seeding.

Version 0.6 adds optional fields `extra` and `extraPartial` for formats beyond EPUB, PDF and TXT so earlier readers can still accept the legacy list. The combined limit is 50 full entries. Genre values stay stable on the wire, independent of the display language.

Version 0.13 advertises `largeFiles: true` on the existing catalog action. Until a peer advertises support it receives only entries up to 20 MiB. Capable peers can exchange files up to 250 MiB, with at most 1,000 hashes per manifest and 4 MiB per snapshot. The 50-entry limit applies to the combined browser announcement.

Since 0.15, summaries and manifests may include `edition`. Its optional fields, in serialization order, are `author`, `originalTitle`, `publisher` (title rules), `language` (lowercase, two or three ASCII letters with an optional hyphen and 2–8 alphanumeric characters), `year` (integer 1–9999) and `isbn` (checksum-validated ISBN-13 starting with 978 or 979). Omit absent fields and the empty object. The compact object is at most 380 UTF-8 bytes. Grouping is local to the filtered results. Only `id` determines whether sources can supply the same file.

Version 0.14 introduced `books: []`, `largeFiles: true`, `wanted` and up to 50 `items` containing filename, size, digest, optional title and classification. A legacy snapshot without `items` triggers a compatible full snapshot. The `manifest` request takes a digest and returns one complete, explicitly shared manifest (96 KiB maximum). A listing is only a source hint. The receiver pins the selected name, size and ID, checks the manifest structure and verifies all pieces and the complete file.

### Provider lookup by digest (0.25)

A compact volunteer catalog can include `providers: 1` and a `providerKey` of 64 lowercase hexadecimal characters. This key is fresh for a community room and independent of signaling. Turning off help destroys the signer. Other clients can ignore both fields. Rust hosts still answer their direct search and manifest requests.

A volunteer selects up to two capable live neighbors nearest to each shared digest by XOR distance from their public keys. Over WebRTC it sends each a `providerPut` event of at most 512 bytes. [Record format](apps/web/provider-records.js) uses the standard Nostr event signature with kind 20747, an empty tags array and the compact JSON content tuple `["openread-provider-v1",peerId,digest,available,seq]`. The tuple carries a 20-character alphanumeric room ID, lowercase file SHA-256, boolean and an increasing positive safe integer. No 20747 event is published to a signaling relay. Refresh after 30 seconds, expire 60 seconds after issue and reject timestamps more than 5 seconds ahead. Set availability false on withdrawal. Cached records require the same peer ID, advertised signer and current direct listing. Keep a sequence high-water mark for that live signer after a withdrawal. A new catalog removes absent listings immediately. Key changes, loss of the channel or disabling help invalidate cached records.

For an exact digest or a stalled transfer, [lookup](apps/web/provider-lookup.js) starts from connected volunteers and alternates direct paths with closer referrals. A `providerGet` request contains only the digest (96-byte envelope limit). A response has at most two signed `events` and eight direct `contacts` with fields `peerId` and `key` (2,048 bytes total). The responder does not forward the request. A referral can prioritize only a current community presence. A signature proves who signed a hint under a temporary key. It cannot prove ownership of a room ID, possession of the file or an independent operator. Only a direct listing can supply a new file through this path. Manifest and piece checks remain mandatory.

The [directory](apps/web/providers.js) budgets 64 incoming record checks and 32 incoming lookup requests per second per room. A lookup allows three concurrent operations, 12 probes of up to two seconds and six direct checks of up to three seconds within a six-second window. Cancellation stops pending work. Duplicate contacts and unreachable paths may reduce coverage. Ordinary volunteer search, Rust search and paced expansion still handle misses and older peers. These budgets apply to the optional lookup, not the number of live neighbors.

### Volunteer discovery

Version 0.14.2 advertises `volunteer: true` and `indexVersion: 1` by default. Disabling participation withdraws both and clears the in-memory index. Seed selection is independent. Each seeder sends its own `shards` bitmap to each capable volunteer. Each of 64 positions goes to the two highest [capacity-weighted rendezvous scores](protocol/routing.md#assignment-and-routing) among its connected volunteers, or one when only one is available. A membership change recomputes the assignments. Older volunteers without an index version receive ordinary summaries and their listings can be indexed locally.

[peer-index.js](apps/web/peer-index.js) hashes lowercase three-code-point substrings of each title, original title, author, ISBN and filename, plus exact file digests, to slots. A holder keeps literal key → (source, listing) entries for its assigned slots. A replacement catalog, withdrawal or disconnect replaces those entries. A `routing` message carries a 1,024-byte bitset. For each retained key, set bit `hash(key) % 8192`, least significant bit first in each byte. Collisions may send a query to a peer with no match. A stale mask can delay a result. Matches in later waves can be skipped after a hit.

A requester sends `find {query, leaf: false}` in waves of up to three volunteers, checking positive routing masks first, then missing masks and finally negative masks. Each wave has four seconds. A usable result, cancellation or exhaustion of eligible volunteers stops further waves. On an index miss the recipient checks shared summaries from connected volunteers, excluding the requester, without forwarding. Legacy peers may forward once. A `leaf: true` request searches only local seeds. Responses have at most 20 summaries and 32 KiB. The requester checks the query, deduplicates by digest and retains matching responses from live volunteers. Each requesting peer gets one request per action per 300 ms. The first routing hint for a connection does not invalidate a pending or accepted answer. A positive first hint after a miss or a changed hint can trigger another search. The reader serializes recovery and search on each connection and waits at least 300 ms after the previous reply. A refused initial text page allows one explicit retry.

### Distributed text search (0.26)

A volunteer with `indexVersion: 1` can also advertise `textVersion: 1`. An announcing source computes an independent 64-bit `textShards` assignment over those volunteers using the same two-owner rule. [The text index](apps/web/text-index.js) takes distinct three-code-point substrings within words of each volunteer listing. It stripes a common posting list across files with `(hash(gram) ^ hash(digest)) & 63`. Only assigned postings enter the index. Each tab keeps at most 262,144 extra references. A `textRouting` message holds 1,024 unsigned bytes, with a saturating count at `hash(gram) % 1024` for each retained posting.

The reader uses low nonzero counts to select one normalized term of at least three code points. It requests `textFind {term, after}` over the data channel, sharing the existing `find` budget and response limits. Responses contain `{items, after}`. Start with the empty string. An empty response cursor ends the list. Otherwise, use the returned cursor only on explicit continuation. A lowercase digest resumes after that indexed item. A tilde starts a second pass over current volunteer summaries skipped by the index. A tilde followed by a digest continues this pass. Both passes sort by digest and exclude the requester. Missing and stale counters affect ordering only. A concurrent change can move a listing behind a cursor. Start a fresh search to see it.

The reader filters the summaries locally. All whitespace-separated terms must match literal substrings across filename, title, author, original title, language, publisher, edition year and ISBN. Matching ignores case and Vietnamese accents. A valid ISBN entered alone converts to ISBN-13. A full digest uses exact lookup. Older peers and short-only terms keep `find`. Old implementations can have narrower matching rules.

A Rust host may advertise `textSearch: 1` in its encrypted answer. Then a reader can send `search2` with the same query field, sequence and response format as `search`. Both operations share six searches per second per channel and the 50-result limit per request. The host receives the full query and checks its own index. HTTP and legacy search keep their existing behavior. The original routing summary may miss a folded spelling or edition field, so a negative host remains eligible.

### Direct introductions

An `intro` request carries `{id, leaf}` and follows the same two-level rule, trying up to three eligible volunteers in rotation. A missing or mismatched manifest can trigger another introduction. A corrupt piece can rotate a ticket twice. Each retry must match the original digest and piece hashes. The seeder returns a random UUID ticket. Both endpoints use the ticket for a two-seat password-protected Trystero room, with only manifest and piece actions for that ID. The intermediary knows the ticket. Treat all endpoints as untrusted. The seeder permits two temporary rooms and closes idle rooms after 60 s. Opting out closes incoming rooms. No files or pieces pass through the intermediary.

Legacy peers can send a compact have update with `id` and `mask`, coalescing changes over 120 ms. It only updates a known partial manifest for the same peer and file. Leaving drops that peer's availability. Catalog rows may remain visible without a live source until reload.

## Piece exchange

The piece request carries `id` and a zero-based integer `index`. Its response is binary, up to 256 KiB. Starting in 0.12, a peer only serves opted-in complete files after local content checks. It can consume legacy partial announcements but never sends partial manifests, have updates or partial bytes. The manifest remains pinned for a transfer. The scheduler ignores other manifests with conflicting lengths or part hashes.

The client schedules up to four distinct pieces concurrently. The fewest available sources wins, with randomized ties. Prefer less busy peers, then partial sources to spare full seeds. A wrong length or hash excludes a source for the current download. Transport failures and 12-second timeouts have a five-second cooldown. Without a usable source the app keeps verified pieces in memory and waits for catalog updates, piece notifications, a retry deadline, tab resumption or cancellation.

Only checked bytes enter the local progress mask. The final digest and local content checks must pass before saving or seeding a complete copy. A digest from an untrusted peer is not an authenticated statement about the publisher. An attacker can advertise a consistent set of per-piece hashes with a false whole-file digest. Verify trusted digests independently.

## Reload recovery

An active tab keeps its manifest, opt-in flag, start time and random transfer token in session storage. IndexedDB holds each verified piece under the start time, token and piece index in a separate database. On reload, the tab validates the manifest and rechecks every saved piece against its pinned SHA-256 before using it. Missing or damaged pieces are requested again. A cached complete file takes precedence. Recovery requires the same browser session and surviving storage.

On completion or cancellation the client drops its session record and requests deletion of its partial pieces. A new visit prunes abandoned records whose start time is more than 24 hours old. Closing or force-quitting the browser may prevent cleanup until a future visit. A storage failure leaves an in-memory transfer usable while the tab remains open.

The client applies the same [file checks](SECURITY.md#file-screening) after recovery. Failed checks prevent download and seeding. Older clients may still transmit unsafe files.

## Rust WebRTC transport v1

This separate protocol preserves Trystero room framing for browser pairs. Both sides use fresh keys per session and the default Rust discovery relays. Rust requires `--p2p`. Since 0.18 neither endpoint sets a fixed count of healthy connections. Host discovery uses [NIP-01](https://github.com/nostr-protocol/nips/blob/master/01.md) ephemeral events with a 30-second clock tolerance.

1. Every 15 seconds Rust publishes kind `20744`, empty content and a single `["t","openread-rtc-v1"]` tag. The announcement contains no URL or catalog.
2. Chrome creates an ordered reliable channel labeled `openread-rtc-v1`. Kind `20745` targets the host with a single `p` tag. Its [NIP-44 v2](https://github.com/nostr-protocol/nips/blob/master/44.md) plaintext is the complete offer SDP. Rust checks the signature, recipient, timestamp, duplicate event ID, candidate count and media section before negotiating.
3. Kind `20746` targets the browser. The encrypted JSON contains `offer` (the initiating event ID) and `sdp` (answer). Hosts supporting direct catalog pages also send `catalog: true` inside the encrypted answer. The browser verifies the host signature and offer binding. Both sides limit relay verification to 64 events per five seconds. The browser verifies up to 16 additional peer hints per five seconds. Relays see identifiers and timing. Signatures bind session keys and confer no publisher trust.
4. The channel accepts JSON requests up to 2 KiB with a uint32 `seq` and an `op`. `ping` returns the effective catalog revision, `search` takes `query` and returns up to 50 local v2 summaries as a JSON array, `manifest` takes `id`, and `piece` takes `id` and zero-based `index`. Only the local share and verified operator-approved file copies are served. No remote index hints, URLs or filenames are accepted as paths.
   When the answer advertises catalog support, `catalog` takes a zero-based `page` and returns one compact v2 catalog page with no URL. A standalone client checks the complete sequence against the heartbeat revision before replacing its previous snapshot. A changed revision triggers a retry on a later heartbeat. Two concurrent automatic imports share a 32 MiB JSON budget across retained and in-progress catalogs in a tab. This measures serialized data, not heap usage. A host without room to sync remains searchable and can retry after space is released. Larger libraries and older hosts remain searchable on demand.
5. Each binary frame is at most 16 KiB. A four-byte big-endian sequence and one byte (0 continuation, 1 final, 2 error) precede the payload. Text uses UTF-8. The client limits reassembly to 64 bytes for a revision, 96 KiB for JSON and 256 KiB for a piece. Its 12-second request deadline also applies to the 10-second heartbeat. Rust closes idle channels after 35 seconds and bounds per-peer traffic to 256 requests, six searches and eight manifest requests per second.

Since 0.23.1 the [Rust host](apps/host/src/rtc.rs) accepts the first in-band channel on stream ID 1 when a full ICE reader takes the DTLS server role. The host still serves a single application channel. The label, operations and signaling format are unchanged.

### Bounded discovery (0.17)

The encrypted answer may include `presence: true`. Only then may a client request `{"op":"presence","seq":n}` at most once every 15 seconds per channel. The response is a JSON array of at most four original signed kind 20744 events (4 KiB total). Hosts rotate fresh samples from their configured relays, keeping a cursor per reader. Clients check the original signatures, empty content, tag and timestamp again. No discovery URL, relay address, catalog identity or ICE configuration is accepted from a hint. Old clients ignore the capability and old hosts continue to work through relay discovery.

As of 0.24 the browser also samples Rust hosts while idle. For N connected, pending and eligible waiting hosts combined, the preferred number is twice the ceiling of log₂(1 + N), less the pending count, with a minimum of one negotiation wave. At most eight host setups are pending at once to leave capacity in the answer budget. A miss, explicit continuation or stalled download can exhaust the fresh candidates in paced waves. Stopping expansion leaves active channels intact. Hosts whose presence expires must announce again.

The browser checks freshness before each dial, ignoring duplicate and older records. Attempts start 625 ms apart. A valid heartbeat can shorten the next interval to 312.5 ms while fewer than eight setups remain pending. Sample requests stay 1.25 s apart. Relay signature checks allow 48 fresh announcements and 16 answers per five seconds, with a separate allowance for peer hints. Healthy channels stay open during discovery. Hosts without synced catalogs are queried in batches of three until a match. A waiting download can probe additional hosts by digest even if a known source provided corrupt pieces. Opt-out, offline or page hide ends the session.

Rust budgets 32 offers and 32 announcements per five seconds with separate bounded input queues. It remembers offer IDs for 65 seconds and permits one session per ephemeral browser key. Handshake parallelism follows the Tokio worker count. A setup permit is released on channel establishment or failure. A queued offer waits at most ten seconds and must still be fresh. Bursts can drop frames. New signed announcements provide retry opportunities. These safeguards do not prevent a Sybil flood.

The community room has no OpenRead participant cap. Each browser keeps live listings and up to 500 unavailable listings for browsing history. Trystero 0.27 limits concurrent signaling negotiations to 64 and OpenRead configures a 5 MiB receive budget for that room. Ticket rooms retain the two endpoints required for a private introduction. Legacy initiators, differing membership views, repeated misses and churn can still bring the graph close to a full mesh with quadratic traffic. The browser never closes a healthy connection just to fit a preferred neighborhood. Browser WebRTC limits, UDP sockets, file descriptors, CPU, memory and bandwidth ultimately constrain live connections.

Run `npm run test:rotation` and `node tests/integration/client-capacity.mjs` in that order from the repository root with stable Rust and Chrome installed. The second rotation run hides the fifth host from the browser's relay subscription to exercise the exchange path.

## Optional web seed protocol v2

- `GET /openread/v2/catalog` and `GET /openread/v2/catalog/{page}` use v1 page numbering, revision and ETag semantics. Version 2 omits `wanted` and returns `name`, `id`, `size` and optional `title` and `edition` for up to 50 entries. The browser loads page zero automatically and one more page per explicit request. A 404 or 405 on the initial v2 probe enables v1 fallback.
- When a configured web host advertises `stream: true` on a multi-page v2 catalog, the browser reads `GET /openread/v2/catalog-stream`. The response is newline-delimited JSON. Each line contains one v2 page of up to 50 summaries from the same immutable revision, starting at page zero. A missing page, repeated ID, revision mismatch or truncated line invalidates the stream. The browser retains the previous complete catalog until the next one is ready. Older hosts are read automatically using numbered pages.
- `POST /openread/v2/search` takes a UTF-8 plain text body, limited to 1,024 bytes and 3–192 characters after trimming and lowercasing. It matches a literal substring of the title, original title, author, canonical ISBN or filename or an exact 64-character hex digest, returning `{version:2,revision,books}` with up to 50 summaries. No user-supplied FTS syntax runs. At most four searches can be in flight. A busy host returns 503. The browser ignores stale results and clears its 12-query cache on a revision change or disconnect.
- `GET /openread/v2/manifest/{id}` returns the full manifest for one selected file. The browser limits each v2 page, manifest or search result to 96 KiB. Requests for pieces still use v1. A resumed download can locate its provider by submitting its pinned digest even when the file is outside the loaded pages.

Since 0.14.4, catalog and search responses can also carry `titleRevision`. Both hashes process listings in ascending digest order. For `revision`, hash each lowercase hex ID, its UTF-8 filename and a NUL byte. For `titleRevision`, use those same bytes and append a NUL, the UTF-8 title and another NUL for each titled entry. Omit the second hash if all entries lack titles.

Since 0.15, `editionRevision` uses the same input as `titleRevision`. Immediately after each listing that has an edition, append byte `0xff`, the compact UTF-8 edition JSON in the field order above, then a NUL byte. Omit this hash when no listing has edition data. Use `editionRevision`, then `titleRevision`, then `revision` in order of availability for paging, cache invalidation and replica verification.

### Rust index replicas

By default the Rust host subscribes to [Nostr](https://github.com/nostr-protocol/nips/blob/master/01.md) ephemeral kind `20743` with tag `["t","openread-host-v1"]`. Default relays are `relay.damus.io`, `nos.lol` and `relay.primal.net` over WSS. Only a host with `--public-origin` sends events. It generates a fresh signing key per process and sends its bare HTTPS origin as content once per minute. The receiver checks the signature, kind, tag and timestamp. It rejects events older than 90 seconds or more than 30 seconds in the future. The lease expires after 180 seconds without a renewal, checked every ten seconds.

A discovered origin must use a DNS name on HTTPS port 443. Each v2 catalog page must include `identity: {origin,pubkey}` matching the signed announcement. Explicit `--index-peer` sources use their configured origins without Nostr. Neither path follows redirects or imports another replica’s suggestions.

A replica reads the complete sequence of v2 pages in digest order. A page holds at most 50 summaries and 96 KiB. Each page gets a separate timeout. Only a complete snapshot with a matching SHA-256 revision becomes searchable. A failed refresh removes the shard. Catalog `indexRevision` invalidates browser query caches independently of local file revisions.

Search responses include `neighbors`, up to five `{origin,book}` hints per page. When `moreNeighbors` is true, repeat the same POST body at `/openread/v2/search/1`, then increment the page number. Results can shift if sources change. The browser checks each hint and waits for the user to save the address. Replica listings never enter local manifest or piece routes.

## Optional web seed protocol v1

A web seed is an independent read-only source. Browsers check their own HTTPS origin and up to five manually configured origins. HTTP is supported for loopback testing. WebRTC messages cannot configure HTTP destinations. There is no registry or mandatory host.

- `GET /openread/v1/catalog` returns the first page. `GET /openread/v1/catalog/{page}` accepts a zero-based page number. An out-of-range page returns 404. Pages contain at most 50 full manifests in ascending content ID order. The host has no fixed total count limit.
- A response has the form `{"version":1,"books":[...],"wanted":"","page":0,"pages":2,"revision":"<sha256>"}`. Each page has its own ETag. All pages share a revision computed from the ordered IDs and filenames. Empty catalogs have one empty page. A v1 host without pagination fields is treated as a single page.
- The browser accepts at most 4 MiB per decoded page. A batch stops after 10 pages or after a page brings the batch to at least 8 MiB. Further batches require a user action. A changed revision, duplicate ID or inconsistent page sequence during a batch invalidates the batch. Only local page numbers are appended to the configured origin.
- `GET /openread/v1/pieces/{sha256}/{index}` returns raw bytes for a zero-based index, at most 262,144 bytes. The final piece can be shorter. Unknown, changed and missing pieces return 404. Busy hosts may return 503. The client applies the same pinned piece and whole-file hash checks as for WebRTC.
- Catalog refreshes normally occur every 30 seconds. Requests omit credentials, refuse redirects and time out after 12 seconds. An unavailable source can return on a later poll. Removing a configured origin cancels its pending requests. The origin that serves the page is checked automatically.
- `GET /` serves the browser app, `GET /OpenRead.html` downloads the same bytes and `GET /healthz` tests HTTP liveness.

## Browser session replicas (0.19)

A replica uses the existing catalog, manifest and piece messages. No new permission field travels over the network. A local approval pins the digest, filename and length of a direct browser listing. Partial downloads, host indexes and introductions do not count toward the target of three advertised full copies. Only direct browser peers supply replica bytes. The client reserves up to 64 MiB of file contents in total before copying, processes one file at a time, checks every piece and the whole digest, and screens the file before announcing it. This quota excludes transient buffers. Personal seeds take precedence within the 50-entry wire format. A session approval and its bytes are never written to storage or a checkpoint.

## Host defaults in 0.20

Discovery remains enabled on first use. A prior browser opt-out or `--no-discovery` suppresses the corresponding discovery path. Neither discovery nor index replication authorizes file publication over WebRTC. Rust requires `--p2p` for that. Browser HTTP reads require a matching Host and same Origin when present. Only `--public-http` allows cross-origin reads and proxy hostnames. Existing public deployments must opt in explicitly when upgrading.

## Host search and replica repair (0.21)

A Rust host may advertise `routing: 1` in the encrypted answer. Only then may the browser issue `{"op":"routing","seq":n}` on the established data channel. The response contains the exact 64 ASCII bytes of the ping revision followed by a 1,024-byte bitmap. A host snapshots both together. For each overlapping three-code-point sequence in each lowercased indexed field, hash its UTF-8 bytes with 32-bit FNV-1a. Use the low 13 bits as a bit index, least significant bit first within each byte. Ignore missing, mismatched or malformed summaries. A saturated summary can match every query.

The browser sends no search terms through the signaling relay. It probes matching unsynced hosts first, then unknown and negative hosts on a miss. Batches contain at most three hosts at a time and stop on a verified matching listing. Full SHA-256 lookups bypass the bitmap. This ordering does not authenticate results. New hosts arriving one by one during search may each receive the query. A miss can still reach every eligible host.

At three or more advertised copies a new approval reserves space in standby. Below three, a short randomized delay lets peers settle before another copy starts. The tab checks consent, available sources and quota again before publishing. A failed attempt delays the next copy and excludes the failed peer. Withdrawal cancels pending repair. Multiple tabs may overshoot the target because availability is estimated from direct announcements.

## Discovery and explicit continuation (0.22)

An operator can replace the signaling relay list with a trusted rendezvous. A browser invitation selects one endpoint for community, ticket rooms and Rust signaling in the current page. No network message authorizes an endpoint change. The invited mode suspends site and saved HTTP catalogs. Loss of signaling does not force disconnection of a working data channel. A new connection still needs a common reachable rendezvous and a viable ICE path. Rust operators can use `--relay` with the same endpoint.

Search retains the current query's live results and resumes the two independent queues on explicit continuation. A usable hit pauses further waves on that queue. Changed coverage, changed host revisions and new connections can make a destination eligible again. Removed sources lose their routes. Changing the query cancels the old pass. Per-response bounds remain unchanged.

Operator-pinned disk copies use the existing manifest and piece formats. A verified local copy is served like any complete file. Announcements cannot assert durable ownership or establish independence between holders.

## Saturated routing summaries (0.23)

The Rust host advertises `routingCompact: 1` alongside `routing: 1` in its encrypted answer. Only clients seeing both values may send `routing2`. The legacy `routing` operation always returns the 64-byte revision followed by all 1,024 mask bytes.

A `routing2` response has the same layout unless every bit is set. In that case a single `0xff` follows the revision. Accept the short form only for that operation, exact length and matching heartbeat revision. Treat the reconstructed mask as a possible match for every query. Ignore malformed or stale summaries and retain direct search eligibility. A full mask still costs one search per host on a miss.

## Repair from approved sources (0.27)

No new permission travels over the wire. Browser repair selects among approved files with one or two matching direct browser sources. It favors fewer sources and breaks ties in approval order. An active copy finishes before another starts unless it loses eligibility or a user download takes priority. Since 0.29 a repair reads the manifest and every piece from one direct source. Failure excludes that peer from the eligible sources for this file and starts exponential backoff. The next attempt can use a different connected source. Three untested advertisements can still keep a copy on standby. Standby times have jitter. The target of three is an estimate based on announcements.

A durable host pin may list additional operator-approved origins with the same digest, size and filename. The host never follows a hint to obtain file bytes. It tries each origin separately and checks the entire download before publication. See [durable file copies](apps/host/README.md#durable-file-copies) for restart, backoff and withdrawal.
