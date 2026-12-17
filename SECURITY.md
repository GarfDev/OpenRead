# Security and privacy

See the [usage disclaimer](DISCLAIMER.md) for the consequences of each browser and host action.

OpenRead is experimental and has not undergone an independent security audit. Treat every remote peer, catalog entry and document as untrusted. Check an independent digest when possible. Never treat a filename or a successful transfer as evidence of safety.

Opening OpenRead automatically contacts public Nostr relays and STUN infrastructure. They may observe network addresses and timing. Direct peers may see your IP address, advertised filenames, file identifiers, available pieces and which ID you request. WebRTC transport encryption does not hide this information from endpoints. There is no anonymity or revocation of remote copies.

Only share redistributable books. Previously selected seeds resume automatically on opening or reconnecting. To review them without sharing, open the app offline and disable unwanted seeds before restoring connectivity. Browser storage may be cleared, evicted, or unavailable. Stop sharing on each open tab. If storage reports an error while disabling a seed, clear the application's local data before reconnecting or verify that the change persisted. Clearing local data can remove saved books.

An unfinished download leaves a temporary manifest and its sharing selection in the current tab’s session storage. Saved pieces in IndexedDB can contain readable portions of a book. Reloading this tab can resume a pending request and its selected sharing mode. Cancel to clear the pending request. Old pieces are eligible for cleanup on the next visit after 24 hours from the start. Clear site data to remove local records, including saved books. Files already saved to Downloads are separate.

If a vulnerability is found, report it privately to the maintainer using the channel that supplied this copy, or use private vulnerability reporting if the source repository has it enabled. Include the version, minimal synthetic reproduction and impact. Do not publish sensitive data or exploit details in public issues.

## File screening

**OpenRead cannot guarantee malware-free files.** A peer can supply correct hashes for malicious bytes. A modified client can ignore every publishing rule. Upgrade both the HTML client and native host. Older downloads and independent peers cannot be recalled or upgraded remotely.

The [shared checks](host/screen/src/lib.rs) run locally. They cover selected filename tricks, executable signatures, UTF-8 text, selected script and object markers, PDF actions, and basic document structure. ZIP-based formats are inspected in memory with a maximum of 2,048 entries, 16 MiB per entry, a combined unpacked size of at most the archive size plus 64 MiB, and a 200:1 per-entry expansion ratio. The checker rejects encrypted ZIP entries, traversal paths, duplicate names, overlapping entries and unsupported resources. It does not write extracted files to disk.

Screening is conservative and incomplete. Some legitimate files fail, including PDFs with compressed object streams, encrypted books, scripted EPUBs and documents with certain external references. CBR and KFX are disabled. MOBI, AZW and DjVu receive limited structural checks. Embedded images, fonts, compressed objects, disguised scripts, reader vulnerabilities and arbitrary text can evade these heuristics. A successful check does not establish that a document is safe, legal or actually a book.

The maximum input is 250 MiB. Large files can use more than their own size in memory during hashing and scanning. The browser never renders a book or automatically opens the download. It checks the complete file before saving it or offering any bytes to peers. Temporary pieces may exist in IndexedDB before the full check. Saved copies are rechecked before use. A blocked stored copy is skipped, not erased. If WebAssembly cannot run, the client cannot share unchecked files.

Use current endpoint protection and a patched reader. Check a trusted publisher digest independently. The browser has no antivirus signature database. For a dedicated host, enable [local ClamAV](host/README.md#clamav) and keep its signatures current. A remote host's claims about scanning are never trusted.

## Dedicated hosts

The host is a public, read-only distributor with no authentication. Its default listener is loopback. CORS permits any website that the browser allows to reach the host to read its catalog and pieces, even on loopback. Never select a personal documents folder. Use a dedicated directory, a non-privileged account and read-only permissions. Do not place secrets, keys or server configuration inside it. Anyone with access may keep copies after you withdraw a file.

The browser contacts its current origin and hosts you add. Hosts can observe your IP address, search terms, book IDs and piece indices. When you type 3–192 characters the client automatically sends the query after a short pause to compatible hosts and volunteer peers up to two hops away. Clearing the input cannot recall a query. The host client keeps up to 12 queries per origin in tab memory until eviction, disconnection or revision change. Browser peers can log, alter or forward messages beyond the advertised limits. The intermediary knows the temporary connection ticket. Accepting volunteer requests is off by default and lasts only for this tab session. It can expose your IP to additional peers. Only opted-in books are eligible for a direct introduction. Enter only origins you trust. A host serving the web app also controls the JavaScript on that origin. Use the standalone release with a manually entered HTTPS host if you prefer to keep the app separate. Hosts are never taken from remote catalogs.
