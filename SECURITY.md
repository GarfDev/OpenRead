# Security and privacy

OpenRead has not undergone an independent security audit. Treat peer listings and files as untrusted. See the [usage disclaimer](DISCLAIMER.md).

## Who sees your activity

- Opening OpenRead contacts Nostr relays and STUN services. They can see network addresses and timing. Direct peers can see your IP, shared filenames, available pieces and requested IDs, even over encrypted WebRTC.
- After 350 ms of inactivity, OpenRead sends queries of 3–192 characters to compatible hosts and volunteers up to two hops away. Recipients can record or forward them. Clearing the input cannot recall a query. The tab caches up to 12 queries per host until eviction, disconnect or a catalog revision change.
- Volunteering defaults on. Your tab holds selected postings for neighbors’ shared titles in memory and can introduce downloaders to books you already seed. This exposes your IP to more peers. Intermediaries see the ticket. Disable **Hosts → Help peers search** on active tabs. The setting persists where local storage is available.

**Host discovery.** Searching can contact every eligible volunteer and unsynced Rust host if earlier requests miss. Newly connected hosts can see your IP, queries and any requested file digests. A Rust host may pass along fresh, signed session announcements from its configured relays. Use separate processes for relay groups that should stay separate. Relays can correlate offers within a session. No persistent identity is required, so a single operator can occupy multiple discovery slots.

**Public Rust sharing.** `--p2p` exposes the indexed contents of the selected directory to any connected WebRTC peer, including future additions. HTTP binding, reverse proxy authentication and HTTP rate limits do not restrict this path. Keep sensitive files elsewhere. Nostr carries signed presence and encrypted offers and answers. Compatible browsers automatically request catalog pages directly over WebRTC. This can expose all indexed titles and filenames to peers. Discovered RTC catalogs share a 32 MiB automatic metadata budget per tab. Book contents are fetched on demand. Peers can learn network addresses and record searches. The source prefix identifies an ephemeral key and does not certify the operator or content. Disable **Hosts → Find public WebRTC hosts** to close this path in your tab. Browser rooms and manual hosts have separate settings.

## Browser storage

Only share redistributable books. Previously selected seeds resume automatically on opening or reconnecting. To review them without sharing, open the app offline and disable unwanted seeds before restoring connectivity. Browser storage may be cleared, evicted, or unavailable. Stop sharing on each open tab. If storage reports an error while disabling a seed, clear the application's local data before reconnecting or verify that the change persisted. Clearing local data can remove saved books.

An unfinished download leaves a temporary manifest and its sharing selection in the current tab’s session storage. Saved pieces in IndexedDB can contain readable portions of a book. Reloading this tab can resume a pending request and its selected sharing mode. Cancel to clear the pending request. Old pieces are eligible for cleanup on the next visit after 24 hours from the start. Clear site data to remove local records, including saved books. Files already saved to Downloads are separate.

## Reporting vulnerabilities

Report vulnerabilities privately to the maintainer through the channel that supplied your copy or GitHub private vulnerability reporting if enabled. Include the version, impact and a minimal synthetic reproduction. Keep sensitive data and exploit details out of public issues.

## File screening

**OpenRead cannot guarantee malware-free files.** A peer can supply correct hashes for malicious bytes. A modified client can ignore every publishing rule. Upgrade both the HTML client and native host. Older downloads and independent peers cannot be recalled or upgraded remotely.

The [shared checks](host/screen/src/lib.rs) run locally. They cover selected filename tricks, executable signatures, UTF-8 text, selected script and object markers, PDF actions, and basic document structure. ZIP-based formats are inspected in memory with a maximum of 2,048 entries, 16 MiB per entry, a combined unpacked size of at most the archive size plus 64 MiB, and a 200:1 per-entry expansion ratio. The checker rejects encrypted ZIP entries, traversal paths, duplicate names, overlapping entries and unsupported resources. It does not write extracted files to disk.

Screening is conservative and incomplete. Some legitimate files fail, including PDFs with compressed object streams, encrypted books, scripted EPUBs and documents with certain external references. CBR and KFX are disabled. MOBI, AZW and DjVu receive limited structural checks. Embedded images, fonts, compressed objects, disguised scripts, reader vulnerabilities and arbitrary text can evade these heuristics. A successful check does not establish that a document is safe, legal or actually a book.

The maximum input is 250 MiB. Large files can use more than their own size in memory during hashing and scanning. The browser never renders a book or automatically opens the download. It checks the complete file before saving it or offering any bytes to peers. Temporary pieces may exist in IndexedDB before the full check. Saved copies are rechecked before use. A blocked stored copy is skipped, not erased. If WebAssembly cannot run, the client cannot share unchecked files.

Use current endpoint protection and a patched reader. Check a trusted publisher digest independently. The browser has no antivirus signature database. For a dedicated host, enable [local ClamAV](host/README.md#clamav) and keep its signatures current. A remote host's claims about scanning are never trusted.

## Dedicated hosts

The host is a public, read-only distributor with no authentication. Its default listener is loopback. CORS permits any website that the browser allows to reach the host to read its catalog and pieces, even on loopback. Never select a personal documents folder. Use a dedicated directory, a non-privileged account and read-only permissions. Do not place secrets, keys or server configuration inside it. Anyone with access may keep copies after you withdraw a file.

Rust subscribes to Nostr by default, even when listening on loopback. Relays and discovered HTTPS hosts see the operator’s IP. Use `--no-discovery` to disable this. Only `--public-origin` announces an address. Relays can retain it. Discovery events contain no filenames, file bytes or search terms.

Discovered hosts must confirm the event key over HTTPS. The resolver rejects private and special-purpose addresses. Requests omit credentials and refuse redirects. A valid signature establishes control of the announcement key and cannot certify the books. Any reachable client can search replicated filenames and origins. Explicit `--index-peer` addresses can reference local systems. Only configure libraries intended for public discovery.

Catalog size and peer count have no fixed cutoff. Malicious sources can consume bandwidth and temporary storage. Run with a dedicated temporary volume or quota. A failed import removes the affected replica. Verify the suggested host before saving it in your browser.

The browser contacts the current origin and hosts you add. Peer catalogs cannot supply URLs. A host can log your IP, searches, book IDs and piece indices. A host serving the web app also controls its JavaScript. To separate the two, use the standalone release and add a trusted HTTPS host manually.
