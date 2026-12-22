# Unified Peer Protocol (UPP) 1

Status: local application profile. UPP versions, room framing, native RPC versions and release numbers are independent. The key words MUST, SHOULD and MAY describe interoperability requirements. This profile adds one operation to two unchanged bindings. It introduces no new public room, service, registry or identity.

## Equal participants

A participant MAY read, offer files, help route queries, store approved index pages, serve those pages, or repair approved files. These are separate roles. A host and a browser acting in the same role have equal authority. Neither client type, uptime, capacity, number of keys, proximity, nor an introduction confers permission. A session identity identifies one route. It does not establish an operator, title ownership or a trust score.

- A reader MUST restrict rendezvous and ICE configuration to its approved scope. Off stops discovery and stays off across restart. After reconnect, discard old capabilities and re-negotiate. Rendezvous exchanges presence and transport setup only. Never include search terms, titles, file IDs or book bytes in public signaling.
- A source MUST expose only current authorized listings. It can withdraw its own listing at any time. Only that source's state changes. Another source of identical bytes retains its independent authorization. A direct lookup MUST NOT trigger forwarding. A source can share a file without agreeing to index other people’s listings.
- Index publication, custody, serving and file replication each require their own permission and resource budget. Follow [signed pages](index-pages.md) for leases, revisions, repair, deltas and stops. Missing, partitioned and expired routes are unknown. An index hint MUST NOT serve as a manifest or as permission to copy. Confirm at a live source. Keep a permitted personal copy private on loss of sharing consent.
- For permitted repairs, prefer scarce reachable listings within local limits, yield to the reader and recheck consent before advertising verified bytes. Route counts are estimates. A repairer becomes a distinct source only by its own consent. Never infer consent from receiving a file.

## Negotiation

Run [room v3](browser-transport.md) with the [browser application binding](browser-wire.md), or [native RTC v1](host-wire.md). A provider offers numeric `"upp":1` on a compact volunteering browser catalog or inside the native encrypted answer tied to the offer. This offers lookup, manifest and piece operations for this session. A reader selects it by sending `lookup`. No extra round trip. Existing manifest and piece encodings remain available to older readers. A reader need not advertise source capability. A new snapshot replaces the browser offer. Disable direct lookup on withdrawal of volunteer status. The browser MUST check current sharing and volunteering even for a request already on the wire.

Unknown, nonnumeric or absent versions select the existing binding. Never probe an old connection with unknown requests. On a compact volunteering browser, send `find` with `{"query":"vuon doc lap","leaf":true}`. If not volunteering, use only listings already made available. On native, send `search2` for text when numeric `textSearch` is 1, otherwise `search`. Legacy digest queries use `search`. A negotiated refusal does not justify a legacy retry to the same source. Previously deployed 1.0.1 and 1.5 clients keep their existing operations.

## Piece capacity

A source MAY include `"pieceSlots":2` beside `"upp":1` in either offer. The value is the maximum number of simultaneous piece requests the source volunteers to accept from this reader on this session. Only integers 1 through 4 with negotiated UPP 1 have meaning. Ignore an absent, invalid or unrecognized hint and use the existing bounded transfer policy. Older readers can ignore the field. A new catalog replaces the previous hint. A disconnected route has no continuing offer.

For a known limit a reader MUST count outstanding requests on that route before assigning another. A smaller offer does not invalidate verified pieces. Wait for outstanding requests to drain as necessary. Treat all eligible sources for the same authorized bytes equally across bindings. A larger offer grants no authority over a listing, metadata, quota or consent. Enforce local limits even when a remote implementation ignores this extension.

The reference reader selects a scarce missing piece among routes with space. For equivalent candidates it minimizes outstanding requests divided by offered slots, using four slots for a legacy route. The local aggregate window is four, or two in conservation mode. The [allocation examples](vectors/allocation.json) use a single missing piece offered by each listed source, subject to eligibility. The result is a zero-based source index or null to wait. The examples describe this scheduling policy. Other readers can use smaller windows.

## Application exchange

All JSON is UTF-8. The example selects a source using two independent queries. All operations run over the authenticated ordered channel. Correlate replies using the binding's request ID. A browser uses the action name and JSON body below. Native flattens the fields into a request with `op` and `seq`. A manifest request uses the digest string directly on room v3.

| Operation | Application data                                          | Success                                           |
| --------- | --------------------------------------------------------- | ------------------------------------------------- |
| lookup    | `{"query":"vuon doc lap"}` or `{"query":"9780306406157"}` | Array of direct listing summaries, no part hashes |
| manifest  | `{"id":"<digest>"}`                                       | Full current manifest with ordered `parts`        |
| piece     | `{"id":"<digest>","index":0}`                             | Raw bytes for a zero-based index                  |

Trim and lowercase before sending. Use 3–192 Unicode scalar values without control characters. A 64-character lowercase hexadecimal query matches the exact SHA-256. For a valid ISBN-10 or ISBN-13 use the canonical ISBN-13. Otherwise use the Vietnamese fold and literal whitespace-separated AND terms in the binding specifications. Search includes name, title, author and normalized ISBN when present. Supplemental fields, truncation and ordering can differ. Check the returned metadata at the reader. A title or ISBN alone never establishes byte identity.

Use the binding's existing search budget for all variants combined. A browser reader sends at most one search per 300 ms per channel (including find and textFind), 1536 B request and 32 KiB reply, up to 20 hits. Native shares the six searches per second, 2048 B request and 96 KiB reply, up to 50 hits. Empty results are local observations. They prove neither global absence nor withdrawal. Treat timeout, error frame, disconnect and expired hints as unavailable. A direct result outside a browser's current snapshot requires reconciliation before use.

Pin the selected digest and size to a live source, fetch its manifest, validate its shape and verify every 262144-byte piece (short final piece allowed) by SHA-256. Verify the assembled length and SHA-256 before accepting. On source loss retain verified pieces, confirm the same content at another willing source and discard obsolete work. A browser snapshot removing the item or native revision change requires revalidation. In the withdrawal scenario the source removes the listing, a new lookup omits it, and requests for manifest and piece fail explicitly. A disconnect alone cannot pass that check.

## Extension process

Document the operation, field, authority, resource limits, error and fallback semantics, both bindings and portable examples before advertising a new capability. Additive metadata MUST be ignorable. Incompatible semantics require a new explicit selection and tests with older peers. Never infer support from the executable version. See the [binding selection cases](vectors/unified.json) and the byte-level vectors in each binding.
