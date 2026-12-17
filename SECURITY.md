# Security and privacy

OpenRead is experimental and has not undergone an independent security audit. Treat every remote peer, catalog entry and document as untrusted. Check an independent digest when possible. Never treat a filename or a successful transfer as evidence of safety.

Opening OpenRead automatically contacts public Nostr relays and STUN infrastructure. They may observe network addresses and timing. Direct peers may see your IP address, advertised filenames, file identifiers, available pieces and which ID you request. WebRTC transport encryption does not hide this information from endpoints. There is no anonymity or revocation of remote copies.

Only share redistributable books. Previously selected seeds resume automatically on opening or reconnecting. To review them without sharing, open the app offline and disable unwanted seeds before restoring connectivity. Browser storage may be cleared, evicted, or unavailable. Stop sharing on each open tab. If storage reports an error while disabling a seed, clear the application's local data before reconnecting or verify that the change persisted. Clearing local data can remove saved books.

An unfinished download leaves a temporary manifest and its sharing selection in the current tab’s session storage. Saved pieces in IndexedDB can contain readable portions of a book. Reloading this tab can resume a pending request and its selected sharing mode. Cancel to clear the pending request. Old pieces are eligible for cleanup on the next visit after 24 hours from the start. Clear site data to remove local records, including saved books. Files already saved to Downloads are separate.

If a vulnerability is found, report it privately to the maintainer using the channel that supplied this copy, or use private vulnerability reporting if the source repository has it enabled. Include the version, minimal synthetic reproduction and impact. Do not publish sensitive data or exploit details in public issues.

OpenRead downloads raw files without unpacking archives or rendering their contents. Use an up-to-date application to open trusted downloads. Extensions are checked but are not proof of content type.

## Dedicated hosts

The host is a public, read-only distributor with no authentication. Its default listener is loopback. CORS permits any website that the browser allows to reach the host to read its catalog and pieces, even on loopback. Never select a personal documents folder. Use a dedicated directory, a non-privileged account and read-only permissions. Do not place secrets, keys or server configuration inside it. Anyone with access may keep copies after you withdraw a file.

The browser contacts its current origin and hosts you add. Hosts can observe your IP address and the book IDs and indices you request. Enter only origins you trust. A host serving the web app also controls the JavaScript on that origin. Use the standalone release with a manually entered HTTPS host if you prefer to keep the app separate. Hosts are never taken from remote catalogs.
