# Signed index pages

A page helps a reader find a potential provider. Only a live provider with the matching room key, peer ID, digest and current listing can confirm a result. A referral grants no right to display a book, download it, seed it or keep its bytes. Readers can still use the existing direct search when page lookup misses, times out or encounters older peers.

## Consent and lifetime

The three settings default to false. With all three off, an explicit lookup can use a matching reply immediately. The reader discards the metadata after the request and keeps a short replay marker.

- **Publish** lets a provider send signed summaries of currently shared files with current positive proofs to peers advertising cache permission.
- **Cache** lets the browser pull and keep verified metadata in room memory. Turning it off clears borrowed pages and aborts repair.
- **Serve** lets a browser answer selective requests using its authorized published pages or permitted cache. A mirror needs both cache and serve to supply another cache. A publisher can synchronize its own pages to caches with publish alone.

These actions use the encrypted Trystero data channel. A serving peer sees the requested term or digest. A cache can learn all permitted summaries in the pages it pulls. The relay does not carry these requests. No action here opens a connection, accepts a URL or requests file pieces.

## Page format, version 1

The compact peer announcement advertises `indexPages: 1` and optional true flags `pageSource`, `pageCache` and `pageServe`. The origin uses its ephemeral `providerKey`. An attached origin must advertise that key, page publication and each requested digest. When the origin detaches, a permitted mirror may forward the original signed material until it expires.

A source sorts up to 50 authorized summaries by digest and groups them into slots 0–9 with at most five rows each. Each row is `[summary, proof]`. Use the [browser summary](browser-wire.md#values) in this field order for the hash input. Emit `name`, `id`, `size`, optional `title`, optional `edition`, then `genre` and `published` (empty strings when absent). Within edition, emit present fields in order `author`, `originalTitle`, `publisher`, `language`, `year`, `isbn`. The proof is a signed positive 20747 event for that digest. The source signs a new generation when a slot changes. Generation numbers increase within the publishing session.

For a tuple X, H(X) is the lowercase NIP-01 event hash with 64 zeroes for pubkey, created_at 0, kind 20748, empty tags and content equal to JSON.stringify(X). Hashes commit to the exact JSON representation.

1. Each leaf is H(`["row", summary, proof.id, proof.sig]`).
2. The root is H(`["page", generation, slot, hashes]`) over the ordered leaf hashes.
3. The seal is a signed event of kind 20748, with empty tags and content JSON.stringify(`["openread-index-v1", peerId, root]`). The seal and every included proof must have the same key and peer ID. Each proof must pass the room's withdrawal check.

## Requests and recovery

Both actions return null on a miss or `[next, seal, generation, slot, hashes, base, rows]`. Cursors start at zero. A positive next cursor advances within the current responder's page list. Zero ends the walk. Cursors are advisory and can move during churn. Readers deduplicate hints by issuer and digest.

- `indexFind` takes `[query, offset]`. The responder searches from offset and returns only matching rows of the first matching page, with the full vector of hashes and an empty base string. The reader checks every returned summary against the query, including Vietnamese folding, ISBN normalization, edition fields or exact digest. The caller may send a selective term and then check the full query on the live source.
- `indexSync` takes `[offset, previousSealId]` from a cache peer. An empty string requests the full page. A responder recognizing the current or immediately previous seal may echo that exact ID as base and omit unchanged rows. The target seal authenticates the resulting page. The receiver combines rows only with the requested base for the same signer and slot. It recomputes hashes, verifies the new seal and proofs, requires every leaf exactly once and replaces the page only after validation. Unknown bases receive a full page. Failure with a base permits one retry without it. A cache can repair from another willing mirror without re-signing.

## Limits and failure modes

- Requests are limited to 1,024 bytes for find and 96 bytes for sync. Replies are limited to 14 KiB. Per second a peer can consume 12 incoming request frames, eight answers, six outgoing probes and 24 verification units. Corresponding room limits are 48, 32, 18 and 64. A response reserves one verification unit plus one per supplied row. Local publication may sign 12 pages per second. The browser in conservation mode lowers the room ceilings to 24 frames, 16 answers, nine probes, 32 verification units and ten new seals per second. Charge the complete reconstructed page against 14 KiB before caching, including unchanged rows. The resulting 448 KiB or 224 KiB limit measures serialized page bodies only. Object overhead, markers and in-flight messages cost extra.
- A lookup uses local matches first, then up to three serving peers, two responses each, at most six hints and one active lookup. Cancelling a lookup releases its slot immediately. Late completion cannot clear a newer lookup. For multiple candidate editions at one peer, attempt a connection once and compare each eligible direct entry with the complete query. Each request has 900 ms and a lookup has 1,400 ms. Up to two background pulls run at once. Each selection scans at most 128 direct entries with a rotating cursor. There are at most 64 saved sync cursors.
- A cache holds at most 32 pages (16 while conserving, with one concurrent pull and double the normal post-pull delay), at most 12 from one immediate supplier and ten slots per signing key. The oldest inserted page is evicted first within the affected limit. The room keeps up to 256 generation markers, with at most 24 new slots attributed to one supplier. Live markers survive cache eviction. New slots fail closed at capacity.
- Seal and proof each expire 60 seconds after their signed timestamp. Up to five seconds of future skew is accepted. On a stable clock, a missed stop can leave a hint usable for up to 65 seconds from receipt. A received stop can invalidate the entire page. When the current direct source replaces its summary for a digest under the same publishing key, retire the superseded page immediately for both serving and lookup. Discard the removed or changed rows. The previous seal and surviving unchanged entries may be retained privately for delta reconstruction until expiry. Never serve this partial base. Keep its generation retired through the marker lifetime, including after a disconnect. Do not apply the change to a different signing key. Older generations and conflicting seals at the same generation are rejected for a known slot. Fresh readers, restarts and partitions can miss withdrawals. A room close discards all pages and markers. No protocol can recall copies already obtained.

Run `node --test tests/index-pages.test.mjs` for signed synthetic cases. The tests simulate peer transport, clock, stalls and churn.

## Example of a deletion and handoff

Use [the signed sequence](vectors/index-pages.json) at its fixed Unix second `at`. Begin with the first summary in the publisher's direct catalog. Request `[0, ""]` and validate `full`. Add the second summary, request `[0, full[1].id]` and validate `add`. Remove the first summary and request `[0, add[1].id]`. The response `drop` has an empty rows array **and a new seal**. Its one hash selects the unchanged second row from the private base. A null response instead means no usable answer. A receiver without the base needs the full page. A page disappearing altogether conveys no signed stop for another source.

An implementation forwarding the surviving page must retain the original issuer, generation, leaf order and seal. A recipient that already cached it can request the same seal again. An unchanged response echoes that seal as its base and supplies zero rows. A different recipient requesting a full page receives all surviving rows. Both the seal and the proofs must still be current. A mirror cannot extend their lifetime.

A file handoff requires a separate affirmative local decision to redistribute that digest, with sufficient space and an eligible live source. Request the manifest and pieces using the [room binding](browser-wire.md), verify each piece and the complete digest, then announce the new source under its own session. Withdraw only that source's advertisement when its grant ends. A receiver that only approved a download keeps a private copy. It never inherits the uploader's grant or the right to republish the original page.
