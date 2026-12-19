# Security and privacy

OpenRead has not undergone an independent security audit. Treat peer listings and files as untrusted. See the [usage disclaimer](DISCLAIMER.md).

## Who sees your activity

- Discovery is on by default. Opening OpenRead normally contacts Nostr relays and STUN services. They can see network addresses and timing. Direct peers can see your IP, shared filenames, available pieces and requested IDs, even over encrypted WebRTC.
- After 350 ms of inactivity, OpenRead sends queries of 3–192 characters to compatible hosts and volunteers up to two hops away. Recipients can record or forward them. Clearing the input cannot recall a query. The tab caches up to 12 queries per host until eviction, disconnect or a catalog revision change.
- Volunteering defaults on. Your tab holds selected postings for neighbors’ shared titles in memory and can introduce downloaders to books you already seed. This exposes your IP to more peers. Intermediaries see the ticket. Disable **Hosts → Help peers search** on active tabs. The setting persists where local storage is available.

**Text search.** A compatible volunteer normally sees one normalized term plus a paging cursor. That term alone can identify a book. Hosts, legacy volunteers and searches without a term of at least three characters can receive the full query. The reader may receive public listings matching only that term and filters them locally. Counts and routing masks can reveal patterns in the shared catalog. A misleading summary can influence where a term goes. Neither a match nor a routing hint authorizes a download or sharing.

**Digest routing.** A full hash search or stalled transfer may reveal the requested digest to volunteers beyond two hops. A digest can identify a known file. Your tab can send signed hints about files you already share to two connected volunteers per digest. Other readers can receive those hints and ephemeral contact IDs. Disabling search help withdraws this participation. Recipients can keep earlier disclosures. A temporary signature cannot establish that two signers are independent or that a book is available. Referrals cannot supply a URL or a trusted manifest.

**Browser connections.** A sparse initial neighborhood reduces routine connection attempts. A miss, explicit continuation or stalled transfer can cause the tab to reach more peers, including peers outside that neighborhood. Older participants can initiate direct connections. Once connected, those peers receive the same public catalog and download status as existing neighbors. A valid presence signature alone cannot establish ownership of a book, a unique operator or a trustworthy directory.

**Host discovery.** Searching can contact every eligible volunteer and unsynced Rust host if earlier requests miss. Newly connected hosts can see your IP, queries and any requested file digests. A Rust host may pass along fresh, signed session announcements from its configured relays. Use separate processes for relay groups that should stay separate. Relays can correlate offers within a session. No persistent identity is required, so a single operator can occupy multiple discovery slots.

**Public Rust sharing.** `--p2p` exposes the indexed contents of the selected directory to any connected WebRTC peer, including future additions. HTTP binding, reverse proxy authentication and HTTP rate limits do not restrict this path. Keep sensitive files elsewhere. Nostr carries signed presence and encrypted offers and answers. Compatible browsers automatically request catalog pages directly over WebRTC. This can expose all indexed titles and filenames to peers. Discovered RTC catalogs share a 32 MiB automatic metadata budget per tab. Book contents are fetched on demand. Peers can learn network addresses and record searches. The source prefix identifies an ephemeral key and does not certify the operator or content. Disable **Hosts → Find public WebRTC hosts** to close this path in your tab. Browser rooms and manual hosts have separate settings.

## Browser storage

Only share redistributable books. [Browser storage](src/storage.js) can retain complete files and their individual sharing choices in IndexedDB. Even a download with sharing unchecked can leave a local copy there. Previously saved seeds can resume automatically on opening or reconnecting. Approved tab replicas stay in memory and disappear on reload. To review them without sharing, open the app offline and disable unwanted seeds before restoring connectivity. Browser storage may be cleared, evicted, or unavailable. Stop sharing on each open tab. If storage reports an error while disabling a seed, clear the application's local data before reconnecting or verify that the change persisted. Clearing local data can remove saved books.

**Stopping a saved seed.** Since 0.30.1 a saved seed also needs a local storage flag keyed by its SHA-256. The flag must match a fresh identifier saved with that specific approval. Approving a renamed copy cannot restore a previous listing with the same bytes. Stop seeding removes that flag before announcing the withdrawal, so a reload during the database update keeps the file private. Missing or unreadable flags disable automatic sharing. Existing saved permissions migrate on first open. If neither store can record a stop, both can retain the old permission. Check the file offline in the same profile and at the same URL before sharing it again. Earlier versions ignore the flag and can resume a seed if you interrupted a stop. Close old tabs and check permissions offline when upgrading or rolling back.

**Upgrading from 0.28 or earlier.** Stopping a saved personal file with the exact contents of a bundled story could leave its sharing preference enabled. OpenRead 0.29 and later clear that older preference before restoring the file, even across language changes. To share it again, select the file and confirm permission. Close older tabs too. On a separate copy or browser profile, check the saved preference there before going online.

An unfinished download leaves a temporary manifest and its sharing selection in the current tab’s session storage. Saved pieces in IndexedDB can contain readable portions of a book. Reloading this tab can resume a pending request and its selected sharing mode. Cancel to clear the pending request. Old pieces are eligible for cleanup on the next visit after 24 hours from the start. Clear site data to remove local records, including saved books. Files already saved to Downloads are separate.

The browser checks [contribution limits](docs/usage.md#contribution-limits) before approving a session copy or returning a file piece, including through introduction rooms. The local budget stores limits, a timestamp, pacing credit and a byte total without file or peer identifiers. No central service receives these counters. A storage error, corrupt record or backward clock can block approvals and uploads. With limits enabled, interrupted requests can still use reserved capacity. A busy tab rejects excess work after eight pending reservations or seven seconds of waiting.

These settings depend on a shared IndexedDB storage area and the local clock. Clearing or losing storage resets the settings and usage. Other profiles, origins, isolated file URLs and older clients may ignore the limits. Close older copies and check the settings after moving the HTML file. Use operating system controls if you need a hard limit on all network traffic.

## Reporting vulnerabilities

Report vulnerabilities privately to the maintainer through the channel that supplied your copy or GitHub private vulnerability reporting if enabled. Include the version, impact and a minimal synthetic reproduction. Keep sensitive data and exploit details out of public issues.

## File screening

**OpenRead cannot guarantee malware-free files.** A peer can supply correct hashes for malicious bytes. A modified client can ignore every publishing rule. Upgrade both the HTML client and native host. Older downloads and independent peers cannot be recalled or upgraded remotely.

The [shared checks](host/screen/src/lib.rs) run locally. They cover selected filename tricks, executable signatures, UTF-8 text, selected script and object markers, PDF actions, and basic document structure. ZIP-based formats are inspected in memory with a maximum of 2,048 entries, 16 MiB per entry, a combined unpacked size of at most the archive size plus 64 MiB, and a 200:1 per-entry expansion ratio. The checker rejects encrypted ZIP entries, traversal paths, duplicate names, overlapping entries and unsupported resources. It does not write extracted files to disk.

Screening is conservative and incomplete. Some legitimate files fail, including PDFs with compressed object streams, encrypted books, scripted EPUBs and documents with certain external references. CBR and KFX are disabled. MOBI, AZW and DjVu receive limited structural checks. Embedded images, fonts, compressed objects, disguised scripts, reader vulnerabilities and arbitrary text can evade these heuristics. A successful check does not establish that a document is safe, legal or actually a book.

The maximum input is 250 MiB. Large files can use more than their own size in memory during hashing and scanning. The reader displays only the three built-in stories as plain text. It never previews the contents of a supplied file or opens a download automatically. It checks the complete file before saving it or offering any bytes to peers. Temporary pieces may exist in IndexedDB before the full check. Saved copies are rechecked before use. A blocked stored copy is skipped, not erased. If WebAssembly cannot run, the client cannot share unchecked files.

Use current endpoint protection and a patched reader. Check a trusted publisher digest independently. The browser has no antivirus signature database. For a dedicated host, enable [local ClamAV](host/README.md#clamav) and keep its signatures current. A remote host's claims about scanning are never trusted.

## Dedicated hosts

The host is a public, read-only distributor with no authentication. Its default listener is loopback. Version 0.20 checks Host and any supplied Origin against the listener. A non-browser client can supply these headers. Only use `--public-http` for intentionally public catalogs. It allows any website that can reach the host to read files, even on loopback. Earlier releases always allowed these cross-origin reads. Never select a personal documents folder. Use a dedicated directory, a non-privileged account and read-only permissions. Do not place secrets, keys or server configuration inside it. Anyone with access may keep copies after you withdraw a file.

Rust subscribes to Nostr by default, even when listening on loopback. Relays and discovered HTTPS hosts see the operator’s IP. Use `--no-discovery` to disable this. Only `--public-origin` announces an address. Relays can retain it. Discovery events contain no filenames, file bytes or search terms.

Discovered hosts must confirm the event key over HTTPS. The resolver rejects private and special-purpose addresses. Requests omit credentials and refuse redirects. A valid signature establishes control of the announcement key and cannot certify the books. Any reachable client can search replicated filenames and origins. Explicit `--index-peer` addresses can reference local systems. Only configure libraries intended for public discovery.

Remote SQLite indexes, including incomplete revisions, share 512 MiB per process. Imports stop below 256 MiB of free space. Auxiliary files and other processes require their own headroom. Malicious sources can consume bandwidth and temporary storage. Run with a dedicated temporary volume or quota. A failed import removes the affected replica. Verify the suggested host before saving it in your browser.

The browser contacts the current origin and hosts you add. Peer catalogs cannot supply URLs. A host can log your IP, searches, book IDs and piece indices. A host serving the web app also controls its JavaScript. To separate the two, use the standalone release and add a trusted HTTPS host manually.

## Operating limits and updates

Keep the share and all parent directories under a trusted account. Give the service read and traverse access only. Keep the process unprivileged and set OS disk, memory and file descriptor budgets. New RTC handshakes pause near the file descriptor limit, under critical memory pressure on macOS or low available memory on Linux. Measurements depend on OS support and the cgroup mount. They cannot guarantee availability under hostile traffic. Keep the host and browser current, verify release checksums, and review advisories for locked dependencies before upgrading. Use `npm audit --omit=dev` and an up-to-date RustSec database with `cargo audit` in a trusted build environment.

Private browser TURN is off by default. The [TURN settings](src/turn.js) apply to this tab. OpenRead keeps the credentials in memory and excludes them from app exports. Use temporary credentials with provider limits. ICE may contact the service and incur charges even when a direct route wins. It can observe addresses, timing and traffic volume. Disabling it affects new connections. Close the page to end existing connections. Do not enter credentials into a page served by an untrusted host. This project has had internal checks only.

## Invited communities and file pins

A first open contacts the default network unless you start with `#invite` or a saved opt-out. The invitation screen accepts a manually approved relay URL only. Custom signaling uses a credentialless, script-disabled frame for community, introduction and native-host sockets. If isolation is unavailable, the app leaves discovery off. The frame isolates pre-existing cookies. The relay still receives the browser Origin and may set a cookie that survives a reconnect within this page. Browser JavaScript cannot verify the IP returned by DNS or prevent rebinding. Use only trusted dedicated operators. ICE may contact STUN services. Invitation mode does not provide anonymity.

**Hosts → Community relay → Forget relay and turn off discovery** also stops automatic web catalogs. Unreadable relay preferences fail closed. If writing the off setting fails, the app stops the current tab and warns that the setting may not persist. A saved seed can be advertised again on the next connected session. Withdraw it before switching communities if that audience is inappropriate.

A Rust file pin tells the host to serve the approved copy until restarted without that pin. Operators must independently verify redistribution rights and withdraw the copy if permission ends. A failure can disclose the digest to the next explicitly approved origin for that file. Remove every entry for the digest to withdraw the pin. Catalog hints and redirects cannot add a backup. Use a trusted origin, a private quota-controlled cache separate from the read-only share, and [review withdrawal procedures](host/README.md#durable-file-copies). Metadata replication alone grants no such permission.

## Directory identity

The 0.23 host opens book files and the title map relative to the original directory handle. It checks the directory and parent identities, skips links and refuses changed files. A listing may remain visible until the next scan. A changed file still fails the piece checks. Give the host read and traverse access only, and keep parent directories under trusted ownership. A local administrator who can replace the process or change the filesystem remains outside this protection.
