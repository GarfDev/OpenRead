# OpenRead native host RTC wire v1

A reader can discover a Rust host, search it and retrieve one verified file without a website, HTTP catalog, browser room or shared identity. This document specifies the interoperable subset and the current optional extensions. It uses NIP-01 events, NIP-44 v2 encryption and one WebRTC data channel. No OpenRead runtime is required by the reader.

## Version and trust boundary

| Identifier                                         | Meaning                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------ |
| 1.0.1 and 1.5.0                                    | Application versions. Neither goes into an offer or request.             |
| `openread-rtc-v1`                                  | Native RTC wire, discovery topic and data channel label.                 |
| `version: 2`                                       | Optional compact catalog page schema.                                    |
| `textSearch: 1`, `routing: 1`, `routingCompact: 1` | Separate encrypted answer capabilities. Require the exact numeric value. |
| `catalog: true`, `presence: true`                  | Separate boolean capabilities.                                           |

The [browser peer protocol](../PROTOCOL.md) uses different framing. Browser listing proofs, stop notices, index pages, HTTP endpoints and Trystero actions do not belong on this channel. A host may be discovered without having the requested file. A valid key proves who signed an event during that session. It says nothing about copyright, safety, reachability or independence.

The Rust operator must explicitly enable `--p2p` to serve RTC. Ordinary host discovery alone does not publish the directory. A loopback HTTP listener does not restrict an enabled RTC share to local users. Use only authorized data. Opening a connection can expose addresses to relays, ICE services and peers. The host sees whole queries, digests and piece numbers. Do not send them to the signaling relay, log SDP or save ephemeral keys. Never derive a new endpoint or ICE configuration from a hint.

## 1. Meet over an approved relay

Use a configured WebSocket relay. Use WSS outside an isolated loopback fixture. Each endpoint generates a fresh Nostr key pair for its session. WebSocket application messages are UTF-8 JSON arrays. Use [NIP-01](https://github.com/nostr-protocol/nips/blob/master/01.md) to serialize, sign and verify events. `pubkey` and `id` are 64 lowercase hex characters, `sig` is 128. Verify the event ID and signature, integer Unix seconds in `created_at` within 30 seconds either side of the current time, exact kind, recipient and sole tag before acting. Reject malformed input. Do not confuse a relay receipt or end-of-stored-events message with a peer.

For the reader subscription below, replace `READER_KEY` with the session public key. You can add `since` to both filters.

```json
[
  "REQ",
  "openread-rtc-v1",
  { "kinds": [20744], "#t": ["openread-rtc-v1"] },
  { "kinds": [20746], "#p": ["READER_KEY"] }
]
```

A host subscribes to 20745 addressed to its own key and 20744 on the same topic. Publish `["EVENT",event]`. A relay delivers `["EVENT",subscriptionId,event]` with the subscriber's ID. Hosts use `openread-rtc-v1` for that ID. A relay need not store any of these ephemeral events. Keep listening for a fresh announcement.

| Kind  | Signer and sole tag             | Content                                             |
| ----- | ------------------------------- | --------------------------------------------------- |
| 20744 | Host, `["t","openread-rtc-v1"]` | Empty string, sent on joining and every 15 seconds. |
| 20745 | Reader, `["p","HOST_KEY"]`      | Encrypted offer SDP string, without a JSON wrapper. |
| 20746 | Host, `["p","READER_KEY"]`      | Encrypted UTF-8 JSON answer bound to this offer.    |

For both directed messages use an established [NIP-44 v2](https://github.com/nostr-protocol/nips/blob/master/44.md) implementation. Derive the conversation key from the sender's secret and recipient's public key, with the roles reversed for decryption. Encrypt with a fresh nonce, put the resulting encoded string in `content`, then sign. Check the host key against the selected announcement. Match the decrypted `offer` exactly to the 20745 event ID. Ignore stale, unrelated, replayed or undecryptable replies.

An answer has this shape. Only `offer` and `sdp` are required. Ignore unknown capabilities. The SDP here is a placeholder.

```json
{
  "offer": "OFFER_EVENT_ID",
  "sdp": "ANSWER_SDP",
  "catalog": true,
  "presence": true,
  "routing": 1,
  "routingCompact": 1,
  "textSearch": 1
}
```

## 2. Establish the channel

1. Create one reliable, ordered, in-band data channel labeled `openread-rtc-v1` before creating the offer. Let WebRTC choose the stream ID, including ID 1 when the reader is the DTLS server. No audio, video or second channel.
2. Set the local description and gather candidates before sending the offer. Send a self-contained SDP. There is no separate trickle operation. The Rust host does not require an explicit `a=end-of-candidates` line. Use a single media line of the form `m=application 9 UDP/DTLS/SCTP webrtc-datachannel` with a numeric port. Keep each SDP within 12,288 UTF-8 bytes and 32 candidate lines. Reject other media sections. Use the authenticated remote description for ICE and DTLS.
3. Wait for the channel to open. Send `ping` before depending on the host. A working channel can outlive signaling. Reconnecting requires a new negotiation. Close and clear pending work on opt-out.

Current Rust limits include 32,768 bytes per signaling frame and message, 32 offers and 32 announcements per five seconds, a 65-second offer replay window and one session per reader key. Offers may wait up to ten seconds for a setup permit and must still be fresh. Resource pressure can refuse a new setup. The host allows 20 seconds to build the connection and another 20 seconds to establish the channel. These are implementation budgets, not reserved capacity. Bound incoming signature checks before expensive work.

## 3. Send a request and read a response

Send one JSON object per data channel message, encoded as UTF-8, at most 2,048 bytes. Use a text message. `seq` is an unsigned 32-bit integer. Do not reuse a sequence while a response might still arrive. Only send the fields listed. Unknown operations, extra fields, invalid types and malformed JSON can close the channel. The host handles requests serially.

```json
{ "op": "search2", "seq": 7, "query": "nguyen nuoc hoc 2025" }
```

Each response occupies one or more **binary messages**, each 5 through 16,384 bytes inclusive. Never concatenate message headers.

| Offset | Bytes    | Meaning                                                    |
| ------ | -------- | ---------------------------------------------------------- |
| 0      | 4        | Matching sequence, unsigned big-endian                     |
| 4      | 1        | 0 continues, 1 completes successfully, 2 means unavailable |
| 5      | 0–16,379 | Payload fragment                                           |

A continuation must advance the response. Rust emits a single empty flag-2 frame on failure. Discard the entire response on error. This can mean busy, absent, withdrawn, invalid or temporarily unavailable. A valid empty search is a successful JSON `[]`. Reject wrong sequences, bad flags, truncated headers, oversized frames and reassembly overflow. Decode UTF-8 strictly **after** joining fragments. Only a successful final frame completes a value.

For sequence 5, `00000005006162` then `000000050163` yields bytes `61 62 63`. For sequence 1, `0000000102` is unavailable. See [portable vectors](../sdk/vectors.json) for a request transcript and negative cases.

| Operation  | Additional fields                                   | Success payload and maximum reassembly                         |
| ---------- | --------------------------------------------------- | -------------------------------------------------------------- |
| `ping`     | None                                                | 64 ASCII bytes, effective revision in lowercase hex, no quotes |
| `search`   | `query` string                                      | JSON array of 0–50 summaries, 96 KiB                           |
| `search2`  | `query` string, requires `textSearch: 1`            | Same shape and bound as search                                 |
| `manifest` | `id` digest                                         | JSON manifest, 96 KiB                                          |
| `piece`    | `id`, `index` zero-based integer                    | Raw bytes, at most 262,144                                     |
| `catalog`  | `page` zero-based integer, requires `catalog: true` | JSON page, 96 KiB                                              |
| `presence` | None, requires `presence: true`                     | JSON array of 0–4 signed 20744 events, 4 KiB                   |
| `routing`  | None, requires `routing: 1`                         | 64 ASCII revision bytes and 1,024 mask bytes                   |
| `routing2` | None, requires both routing capabilities            | Same or revision and one byte `ff` when saturated              |

Use a 12-second response deadline. For long-lived idle connections ping every ten seconds. Rust times out an idle channel after 35 seconds and a blocked response send after ten seconds. Per channel, in a one-second window, request 257 or manifest 9 closes the channel. Search and search2 share six requests per second. Excess searches return unavailable. Wait 15 seconds between presence requests. Pacing, timeouts and request counts are independent of response fragment counts.

## 4. Search and refresh

Trim and lowercase the query. Rust checks 3–192 Unicode scalar values and rejects remaining controls. For search2 it first changes ASCII tab, LF, VT, FF and CR into spaces. A 64-hex query takes the direct digest path in either operation, even when the text index is unavailable. Send the canonical lowercase digest using `search` for compatibility.

- Legacy `search` is a literal, accent-sensitive phrase over filename, title, author, original title or normalized ISBN. A query cannot span a field boundary.
- With `textSearch: 1`, use `search2` for text. Rust normalizes valid ISBN-10/13 to ISBN-13, otherwise folds Vietnamese vowels and tone marks and maps đ to d. It splits on whitespace or U+FEFF. All distinct terms must match as literal substrings, possibly across different fields. Publisher, language and year are also included. The 50-hit limit applies after intersection. There is no search cursor.
- An absent capability calls for legacy search, without assuming equivalent matches. An unsupported request can disconnect an old host. Never use a routing miss to rule out folded or edition matches. A miss, a timeout and an invalid response have different meanings. Retry another approved source or refine the query without silently falling back to HTTP.

A summary contains `name`, `id`, `size` and optional `title` and `edition`. A manifest adds `parts`. The sample below describes exactly the three bytes `abc`.

```json
{
  "name": "abc.txt",
  "size": 3,
  "id": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  "parts": ["ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"]
}
```

Treat names and metadata as untrusted text. Never use them as paths, HTML, URLs or authorization. Reject duplicate IDs, unsafe names, invalid digests and impossible sizes. Current extensions are EPUB, PDF, TXT, MD, FB2, MOBI, AZW, AZW3, DJVU, DJV, CBZ, RTF, DOCX and ODT. Use a nonempty stem of at most 180 UTF-16 units. Reject path separators, hidden names, control and direction-override characters and deceptive executable suffixes. Titles and edition labels are at most 160 UTF-16 units. A compact edition omits empty fields and orders the remaining fields as `author`, `originalTitle`, `publisher`, `language`, `year`, `isbn`. All are strings except numeric year 1–9999. Edition JSON is at most 380 bytes.

### Optional extensions

- Catalog pages contain `version: 2`, `page`, `pages`, `books`, `revision`, and optional `titleRevision`, `editionRevision`. Expect at least one page, up to 50 summaries per page in ascending digest order and one empty page for an empty catalog. Use editionRevision, else titleRevision, else revision. Require the same effective revision as ping and contiguous pages with a stable count. Reject duplicates or inconsistent pages. Only swap in a complete snapshot. Keep direct search available when sync is too large or stale.
- To recompute revision, hash consecutive UTF-8 ID and filename bytes followed by one zero byte per entry, in digest order, using SHA-256. For titleRevision append another zero byte, the title and one zero byte to each titled entry. For editionRevision use the title-aware stream and append byte `ff`, compact UTF-8 edition JSON and one zero byte to each entry with edition data. Omit optional hashes if the respective data is absent.
- Routing hashes each three-scalar window of each lowercased filename, title, author, original title and ISBN separately. Start at 2166136261 for each window. For each UTF-8 byte, XOR it in and multiply by 16777619 modulo 2³². Use the low 13 bits as the bit number, least significant bit first in each byte. Only use masks for the current ping revision. Discard malformed or stale hints. A saturated mask means every match is possible.
- Treat presence samples as hints. Verify each original event exactly as at the relay. Deduplicate by key, prefer newer events and recheck freshness before dialing. Never follow a supplied URL. Without this capability keep relay discovery.

## 5. Verify and handle withdrawal

1. Pin an explicitly selected file's lowercase SHA-256 digest and length. A digest supplied only by a stranger cannot authenticate a publisher. A new listing with the same title cannot replace the selected digest.
2. Fetch its manifest. Verify the ID, integer byte length from 1 to 262,144,000 and exactly `ceil(size / 262144)` lowercase SHA-256 hex digests in order. Never infer a filename or consent from identical bytes.
3. Fetch each piece by index. Check length `min(262144, size - index * 262144)` and its SHA-256 before retaining it. Check SHA-256 over the complete byte stream in index order against the pinned ID. Reject any mismatch. Apply a separate content and safety policy before use. Integrity does not make a file safe.
4. A changed ping revision invalidates the old snapshot. Refetch by digest to confirm availability. The native host does not send a stop notification. Rescans can lag removal. A piece read can fail before the next catalog update. Treat a failed request as unavailable for this attempt, never as proof of global deletion. Remove stale source claims after confirmation or disconnect. Retry only verified matching data from a fresh manifest on another approved channel. Bytes already received cannot be recalled. Downloading gives no permission to seed or replicate.

## Try a reader

The [JavaScript SDK](../sdk/README.md) implements discovery, negotiation, ping, both search modes and verified download. It has no product imports. It deliberately skips catalog synchronization, routing and presence sampling. A second implementation can consume the [JSON vectors](../sdk/vectors.json) without JavaScript. Feed the five requests in order, using a valid revision, a search result, an empty result, the summary extended with `parts`, then the two binary piece frames decoded from hex. Test each invalid first frame on a fresh sequence 1. Apply each invalid manifest override separately to the valid manifest.

Run `node --test tests/sdk.test.mjs` for offline conformance. The [isolated example](../sdk/example.mjs) exercises a real Rust host and tests withdrawal on the same channel. It requires a loopback-only process sandbox. For an independent check, run `node tests/integration/independent.mjs` in that sandbox with `OPENREAD_HOST` set to the absolute executable path. Its [discovery client](../tests/integration/independent.mjs) and [RTC reader](../tests/fixtures/independent-rtc.mjs) use neither the product modules nor the SDK. They search and fetch a synthetic book, verify its digest and check withdrawal while a second file stays available.
