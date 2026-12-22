# Volunteer interoperability profile

This is an additive profile of [UPP 1](unified.md). Browser action names here use [room v3 framing](browser-wire.md). A volunteer on [native RTC v1](host-wire.md) offers direct service and can independently run a reader. Native RTC does not advertise room indexing or ticket exchange. An implementation may support either or both bindings. A common application contract does not bridge incompatible signaling or eliminate the need for a reachable route.

## Participation

| Role            | Authority and limits                                                                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reader          | Ask, verify and retain an approved personal copy. Never infer permission to redistribute.                                                             |
| Seeder          | Offer only items explicitly shared by the local owner. Recheck the current item before responding.                                                    |
| Indexer         | Advertise the individual page rights in [index pages](index-pages.md). A local posting, a signed page and a file copy have separate lifetimes.        |
| Router          | Forward bounded hints or an introduction between willing neighbors. No authority to admit another endpoint.                                           |
| Replicator      | Reserve resources and verify a specific approved copy before offering it.                                                                             |
| Signaling relay | Deliver signaling within the user's approved set. Delivery receipts and return paths prove neither book availability nor administrative independence. |

Roles can overlap. No role inherits the rights of another. A host and a tab can both leave. Never treat an address, key count, uptime, capacity or receipt as an administrator. Discovery Off must prevent discovery and automatic reconnect. Private mode uses only explicitly selected endpoints. Choose another eligible live path after a departure. A group with no common reachable path stays disconnected.

## Assignment and routing

A compact catalog offers boolean `volunteer:true` and numeric `indexVersion:1`. `textVersion:1` adds a separate posting map. Recompute after membership or capability changes. Send each enabled holder the 64 ASCII bits of its `shards` mask and, where supported, `textShards`. The leftmost bit is slot zero. Replacement catalogs supersede earlier ones on that channel. Remove absent entries and discard routes on disconnect.

Define H(s) with unsigned 32-bit arithmetic. Start at 2166136261. For each Unicode scalar c in order, set h to (h XOR c) times 16777619 modulo 2³². Then set h to (h XOR (h >>> 16)) times 0x85ebca6b modulo 2³². Return h XOR (h >>> 13). Right shifts are logical.

For each zero-based slot n and eligible peer ID p, form U = H(p + ":" + decimal(n)) / 2³². Use U² if the holder advertises both numeric `upp:1` and numeric `shardWeight:1`, otherwise U. Choose the two largest scores, breaking ties by ascending ASCII ID. Use all if fewer than two. Run once for indexed volunteers and separately for text volunteers. The profile only allows reducing capacity. Older senders can ignore the reduction. Local admission limits always prevail.

- Legacy postings use the full digest or a lowercase, three-scalar field substring. Store a posting when its slot H(key) mod 64 is assigned. In a 1024-byte `routing` array set bit H(key) mod 8192, least significant first within each byte.
- For each distinct three-scalar substring g within a folded word, assign the text posting for digest d to (H(g) XOR H(d)) AND 63. Increment byte H(g) mod 1024 of `textRouting`, saturating at 255. The reference bounds extra postings at 262144.
- With negotiated `sparseMask:1`, either 1024-byte array can instead be encoded as byte 1 followed by strictly increasing (big-endian uint16 index, nonzero byte value) triples. Unspecified bytes are zero. Send this only when shorter. Exactly 1024 bytes always denotes raw form. Discard malformed hints.

## Selective lookup

A live peer may answer `find` with `{"query":"vuon","leaf":false}` from its index or current volunteering neighbors, excluding the requester. Do not recursively forward. For a capable text holder send `textFind` with `{"term":"vuon","after":""}`. Choose one folded word of 3–192 scalars without whitespace, preferably selective. Reply with `{"items":[...],"after":""}` using direct summary objects. Empty cursor ends the scan. Otherwise echo the returned cursor on explicit continuation. A lowercase SHA-256 seeks strictly past that digest. A tilde starts the unindexed fallback and a tilde followed by a digest continues that pass. Both passes use ascending digest order. Empty filtered pages can still carry a cursor. After a change, restart for entries behind it.

Use the shared [search budget](unified.md#application-exchange), including the pause after a reply. The reference asks at most three volunteers per wave for four seconds. Prefer matching hints but keep unknown and negative paths eligible. Apply all folded terms locally, including language, edition and ISBN. Reject stale replies after query replacement. A term can itself disclose the title. Never put terms or catalogs in signaling.

For a digest, `providers:1` with `providerKey` (32 bytes lowercase hex) permits a `providerPut` action carrying a signed Nostr event up to 512 bytes. Use a room-specific key, kind 20747, empty tags and compact JSON content `["openread-provider-v1",peerId,digest,true,seq]` with boolean availability and increasing positive safe integer sequence. Refresh at 30 s, expire at 60 s, tolerate at most 5 s future skew. Send false when withdrawing. Send only over the data channel to up to two neighbors closest by unsigned XOR of key and digest.

Send `providerGet` with a digest string (96 bytes maximum). The reply (2048 bytes maximum) has arrays `events` (up to two originals) and `contacts` (up to eight objects with peerId and key). Do not forward. The reference allows three concurrent tasks, twelve probes, six confirmations and six seconds total. Hints can prioritize only approved room contacts. Check the current key, ID, digest, positive high-water record, expiry and direct catalog again after waiting. A withdrawal affects that source only. A referral is never a grant.

Use [signed page synchronization](index-pages.md) for authorized summaries. A relay stop for an individual proof is a signed event from that proof's key, kind 30478, empty content, created_at t in seconds, ordered tags `[["d",tag],["t","openread-stop-v1"],["expiration",String(t+60)]]`. The tag is the lowercase NIP-01 hash of [0, proof.pubkey, 0, 30478, [], proof.sig] in compact JSON. Never publish the proof or digest to a relay. Reject expired notices or those more than five seconds ahead. Invalidate the matching proof, including within a cached page. Retain other independent sources. Reconcile via the live catalog on reconnect. A notice can be missed, so expiry remains required.

## Introductions and repair

For an indirect room result use `intro` with `{"id":"<digest>","leaf":false}` (256 bytes maximum). The introducer may ask up to three eligible direct volunteers, one at a time, using the same ID and leaf true. Only a current source creates a fresh UUID ticket, returned as a string (128 bytes maximum). A failed introduction can try the next source. Join room `book-<ticket>` with the same app ID and approved relays, ticket as Trystero password, identity none and two participants maximum. Close on leave or 60 seconds idle. Request only manifest and pieces for the selected digest. Recheck live authority on each request. Do not reuse the ticket as a general catalog or grant.

There is no remote command to authorize a replica. Reserve the entire size locally. Use [UPP transfer checks](unified.md#application-exchange) and local file screening, recheck permission after asynchronous work and advertise only a completed approved copy. A failed path must not disqualify another matching source. Revalidate partial transfers after reconnection. Do not count a hint as a durable copy. The browser keeps session copies, while persistent native pins require local configuration. Actual owner diversity needs independent evidence.

The reference prioritizes the fewest usable live paths, then an interrupted job, then smaller files. One background copy yields to active reads. Aim for three observed paths, reducing the target to two while conserving resources or after five minutes with two stable paths and no additional demand. These are local scheduling choices. Lowering a target never deletes an existing copy. Raising it never authorizes one.

## Reconnection and cache budgets

A successful connection following a signed response can prioritize a previously approved rendezvous for one retry within 90 seconds. Keep the preference local and discard it on room exit. Never add an endpoint from a peer message. A routing hint alone cannot authorize a transfer. A reader with multiple sources can use [piece capacity](unified.md#piece-capacity) on either binding.

If current direct metadata supersedes a cached page from the same source, stop returning that page in results and mirror responses. A receiver can keep the prior seal and unchanged live rows solely as a [private delta base](index-pages.md#example-of-a-deletion-and-handoff) until expiry. Reconcile with the next signed generation. Do not retire another publisher's listing of the same digest. The browser normally admits up to 32 cached pages and two concurrent pulls. When conserving, trim to 16, start at most one pull at a time and double the normal post-pull delay. These are ceilings, never implicit opt-ins.
