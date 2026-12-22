# Using OpenRead

[Download OpenRead.html](https://github.com/GarfDev/OpenRead/releases/latest/download/OpenRead.html) · [Tiếng Việt](vi.md) · [Privacy](../SECURITY.md) · [Developer guide](../README.md)

[Verify the HTML checksum](../CONTRIBUTING.md#verify-a-download) before opening a release file. Open the saved HTML file in desktop Chrome. Saved books remain available offline. Use your usual reader to open downloaded books.

> OpenRead joins a public network automatically. Peers, Nostr relays and STUN servers may see your IP. Check your rights to download and redistribute each book separately. [Disclaimer](../DISCLAIMER.md)

## Find a book

Type a title, author or ISBN. Press **Enter** to focus the first result. **×** clears the query and keeps the filters.

All dates are included by default, even unknown ones. On phones, open **Filters** to narrow results by genre, date, format or source status. Choose a sort field beside the result count and use the arrow to reverse it. **Reset** clears the query and filters and restores newest first.

## Try it with a friend

1. Use **Invite** to send the app to a second device. The HTML copy excludes your books, settings and history. Both devices join the public network.
2. On the first device, choose **Share** and select a file you may distribute. Confirm permission, select **Start seeding** and keep the tab open.
3. On the second device, search for its title and select **Download**. Leave the sharing box unchecked for a download only.

![A browser downloads pieces from two peers, verifies the EPUB and offers to share the complete file.](flow.svg)

Hover over the network status, focus it with Tab or tap it to see relay connections. Green means the socket is open. The mode shows read and write acknowledgements seen on this connection. A dash means neither has been confirmed.

## Search and privacy

Set **Book title** when sharing a file. A book titled **The Orchard** can download as `scan_001.pdf`. Both names are public. [Rust hosts](../apps/host/README.md#book-titles) can set titles in `openread.json`.

Add **Author** to group files under a title. For a translation, enter the original title too. Edition details are public. Expand a grouped title to compare editions, filenames and file hashes before downloading. Similar titles are suggestions only.

When several sources list identical bytes, OpenRead shows your local description first, then the first connected catalog, then search-only results. It uses one description for matching and sorting. Open the details to see conflicts or changes. The file hash cannot confirm an author or edition.

Search by title, original title, author, ISBN, filename or a full SHA-256 digest. OpenRead automatically loads the full catalog of each configured web host. You can search and filter all loaded listings. The table displays 100 groups per page. Downloading a book is a separate action.

Try `kieu nguyen 2021` for an edition of _Truyện Kiều_ by Nguyễn Du published in 2021. Each term must occur somewhere in the listing. The reader also checks publisher, language and year. Vietnamese accents are optional. For an ISBN with spaces or hyphens, enter the ISBN alone. Older sources may need the original spelling or a shorter query.

In a large group, the first list covers only some sources. A miss, **Search more** or a stalled download can open more connections. New peers can see your network address and any files you already share.

Searching by SHA-256 or resuming a stalled download can reveal that digest to volunteers farther away. Their short-lived hints help the reader find a direct source. When you help others search, your tab can publish hints for files you already share. Turning off search help stops new hints. Use the sharing controls to stop serving a file.

Press **Enter** in the search field to focus the first result. Press **Tab** to reach its next action. Focusing a title never starts a download.

After a 350 ms pause, OpenRead sends queries of 3–192 characters to compatible hosts and volunteer peers up to two hops away. They can record your terms. Each remote search can return 50 matches per host. This limit does not apply to local filtering. Compatible volunteers see one selected term of at least three characters and return up to 20 listings at a time. **Search more** can fetch another page even if none of the first 20 matched all your terms. Hosts, older peers and searches with only short words can expose the full query. A missing result may mean the source is offline or outside search range. Rust hosts without synced catalogs and volunteer peers are queried in separate batches of three. On a miss all eligible peers may see your query. Changing or clearing it cancels further batches.

**Hosts → Help peers search** is on by default. Your tab indexes shared titles in memory and accepts introductions for books you seed. Turn it off and save to clear the index and close incoming introductions. File sharing has separate controls.

**Review host** shows a matching title on a neighboring host. Check the address before saving. Saving sends that host your IP and eligible searches.

## Interrupted downloads

Closing the tab stops seeding. Switching apps can suspend transfers. OpenRead reconnects when the network returns, but a download still needs an online source for every missing piece. Some networks block direct WebRTC connections.

Reloading the same tab within 24 hours of starting a download can restore progress if browser storage survives. OpenRead rechecks saved pieces and requests missing or damaged ones. A new tab may start from scratch.

If your browser blocks a save, choose **Download** again. To stop sharing a saved book, select its title and **Stop seeding** in each open tab. Other people keep their copies.

## Before opening a book

Scan downloads before opening them. A matching SHA-256 confirms the bytes match the advertised digest. Anyone can publish a digest for a harmful file. [File screening](../SECURITY.md#file-screening) can miss malware and reject legitimate files, including some encrypted books and PDFs.

## Library and limits

| Resource    | Limit                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------- |
| File        | 250 MiB. Both peers need v0.13 or later above 20 MiB. Large scans can exceed mobile memory. |
| Browser tab | One download and up to 50 seeded books at a time                                            |
| Group       | Limited by device and network capacity                                                      |
| Results     | 100 per page                                                                                |
| Formats     | EPUB, PDF, TXT, MD, FB2, MOBI, AZW, AZW3, DJVU, DJV, CBZ, RTF, DOCX, ODT                    |

## Keep books available with OpenRead Host

The optional [Linux and macOS host](https://github.com/GarfDev/OpenRead/releases/latest) serves files after you close the tab. [Verify and extract the archive](../apps/host/README.md#install), then run the commands below from the extracted directory. Releases are unsigned.

```sh
mkdir -p "$HOME/OpenRead-books"
./openread-host --share "$HOME/OpenRead-books"
```

Put only books you may redistribute in that folder. Open [the local catalog](http://127.0.0.1:7331/). The host scans every 30 seconds by default and has no fixed book count limit. It discovers and indexes public catalogs by default. Relays and those hosts see your IP. Only `--public-origin` advertises your address. Use `--no-discovery` to disable Nostr. For a fixed URL, see [HTTPS setup](../apps/host/README.md#share-over-the-internet).

### Find a Rust host automatically

Use v0.16.0 or later on both devices. Run `./openread-host --share ./public-books --p2p` to make the entire indexed folder publicly searchable and downloadable. In Chrome, keep **Hosts → Find public WebRTC hosts** enabled. With v0.16.1 on both ends, you can browse without typing a search. If the shared 32 MiB RTC metadata budget is exhausted or the host uses v0.16.0, search for at least three characters or add the HTTPS host for full browsing. A Rust WebRTC label identifies a direct source. Discovery needs a shared relay. Some networks block the direct connection.

## Search index

Open **Hosts → Search index · this tab**. With **Help peers search** on, choose any permissions you want and save. All three start off.

- Let peers cache the titles and metadata of files you already share.
- Keep signed listings from peers in memory and repair missing pages.
- Answer searches using the pages you have permission to share.

A search recipient can see the term or file hash. Relays see a signed code when you withdraw a published listing. A hint expires 60 seconds after signing. Other readers may keep information they already received. Index settings do not authorize file copies. A separately approved session replica may ask other peers for the file by hash if the original source disappears.

## Session replicas

Open a book's title and check the filename, size and SHA-256 digest. For a book offered by a directly connected browser, confirm that you may download and redistribute it, then choose **Share in this tab**. The tab collects and verifies its own copy if fewer than three matching complete copies are advertised, including the original. If three sources are already available, your approval reserves space on standby. After a source leaves, a standby tab waits about 1–2 seconds for one remaining source or 3–5 seconds for two, then checks again. Among approved files ready to copy, the one with fewer direct sources goes first. If a copy fails, the tab waits before trying another source. If every source has failed, it waits for a new one. Your own downloads have priority. Withdraw the approval to cancel future repairs. Advertisements are estimates. They cannot prove that peers are independent or will stay available.

**Hosts** shows the reserved space and each file's status. **Withdraw** removes a single approval and its bytes. **Withdraw all replicas** clears the tab's list immediately, even if you later cancel the Hosts dialog. Leaving the page also clears it. No replica is restored on reload or saved to Downloads. Other recipients may retain copies.

The default quota is 64 MiB of approved file contents per tab. Personal seeds take priority within the 50-file announcement format. A file can pass all integrity and content checks and still be unsafe. Only approve files you trust and have permission to distribute.

## Contribution limits

Choose **Hosts → Contribution limits**, check **Apply these limits**, set the three values and save. The controls start off. They never select a book for sharing. To stop sharing a file, withdraw it or stop seeding it in each tab. Turning limits off removes the upload restrictions.

| Control       | What it covers                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------- |
| Replica space | 1–64 MiB of approved session copies per tab, including standby reservations. Personal files are separate. |
| Upload rate   | 256–65,536 KiB/s across tabs sharing browser storage. One piece of up to 256 KiB can start immediately.   |
| Daily upload  | 1–1,048,576 MiB of book pieces per UTC day, including retries. Each piece must fit in full.               |

The counter shows bytes reserved before sending, including interrupted sends. Only uploads with limits enabled count. The total survives turning limits off and back on. Discovery, signaling, transport overhead, downloads, other browser profiles and Rust hosts have separate costs. A private TURN provider may bill more than this counter shows.

The browser shares its rate across readers and tabs using the same storage. Set the [Rust host rate](../apps/host/README.md#shared-book-upload-rate) separately with `--upload-kib`.

Withdraw copies before reducing space below current use. Other open tabs remove their newest approvals first when they learn of a lower limit. If an upload pauses, check the daily total, device clock and browser storage. [Storage boundaries](../SECURITY.md#browser-storage) explain when counters can reset.

## Optional TURN relay

Under **Hosts → Optional TURN relay**, enter a trusted TURN URI such as `turns:relay.example.org:5349`, a temporary username and a password. Choose **Enable TURN**. The change is immediate for new browser connections in this tab. Disabling it keeps active transfers running. Close the page to end those connections. OpenRead clears the settings on page exit. The provider can see IP addresses and may charge for ICE allocation or traffic even if a direct path succeeds.

From v0.20, fetching a Rust catalog from a file URL or another site requires the operator to choose `--public-http`. The default local interface remains available on the host's own address.

## Join without the default relays

A standalone copy of OpenRead works without the download site. To join another community without trying the defaults, open the local file with `#invite` at the end of its address, for example `file:///path/OpenRead.html#invite`. Do this before opening the app online. Get the WSS address separately from someone you trust.

1. Compare every address in **Hosts → Community relay** with the invitation. You can approve up to three distinct WSS addresses separated by commas. Use a dedicated relay without a login or secret URL. The operator can see your IP, page origin and activity timing.
2. Confirm your choice and select **Use relay**. This reloads the page. Save any files first. To use the same relay after future reloads, select **Remember this relay**. Otherwise the next manual reload returns to the defaults.
3. Search for the book and compare editions. **Search more** asks additional sources and exposes the query to them. If the selected source goes offline, keep your search and use **Try again** when a matching source returns.

A lost relay can leave an existing transfer running. New connections need a reachable shared relay and an available copy. If one disappears, OpenRead tries others in the approved group. If none are reachable, approve another shared address separately. Older readers may need a single address from that group. OpenRead never chooses a backup from peer messages. NAT and firewall restrictions may still block direct transfer.

**Forget relay and turn off discovery** interrupts transfers and stops both automatic peer connections and web catalog checks across reloads. **Restore defaults** turns discovery back on. Turning off Rust discovery or volunteering alone leaves the community connection active. A custom relay also pauses web catalogs. Saved sharing choices may resume on a later connected session. Check that you still want to distribute those files.
