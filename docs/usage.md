# Using OpenRead

**Find a book, download the original file, and help the next person get it.** OpenRead is a peer-to-peer library that runs in a browser tab. Each participant chooses which books to share. Books come from connected browsers and optional, independently operated Rust hosts.

[Download OpenRead.html](https://github.com/GarfDev/OpenRead/releases/latest/download/OpenRead.html) · [Linux and macOS hosts](https://github.com/GarfDev/OpenRead/releases/latest) · [Tiếng Việt](vi.md) · [Developer guide](../README.md) · [Protocol](../PROTOCOL.md) · [Privacy](../SECURITY.md) · [MIT license](../LICENSE)

![Two peers send pieces of an EPUB to a browser over WebRTC. The browser checks the file hash, saves it and can optionally seed it to a third peer.](flow.svg)

> **Before joining**
>
> You are responsible for your activity on the public network. Check that you may download a file and that you may share it before turning on seeding. Scan files before opening them. See the [usage disclaimer](../DISCLAIMER.md).

## Try it with a friend

1. **Open the app.** Download [OpenRead.html](https://github.com/GarfDev/OpenRead/releases/latest/download/OpenRead.html) from GitHub Releases and open the saved file in desktop Chrome. It contains the app and three sample stories. No account, installation or build step is required.
2. **Bring a second peer online.** Use **Invite a friend** to send a clean copy of the app. Open it on the second device. Both tabs join the same public network automatically. The top-left indicator shows the number of connected peers and relays.
3. **Share a sample.** On the first device, choose **Share a book → Use the sample collection**. Confirm the sharing rights and start seeding. Keep that tab open.
4. **Download it.** On the second device, search for **Three Short Stories** and select **Download**. Leave the sharing box unchecked for a download only. The browser receives the original file after verification.

> Opening the app contacts public Nostr relays and STUN servers. They and other participants may see your IP address. A copy sent to a friend joins the public network, so anyone connected to you can request books you seed. See [Security and privacy](../SECURITY.md).

## Keep books available with OpenRead Host

[**Get the native host**](https://github.com/GarfDev/OpenRead/releases/latest) for Linux or macOS on Intel/AMD x86-64 or ARM64. Extract the archive for your machine and run the binary from its folder. The Rust executable includes the web app and runs without a browser, Node.js or a Rust toolchain.

```sh
mkdir -p "$HOME/OpenRead-books"
./openread-host --share "$HOME/OpenRead-books"
```

Put only redistributable books in that dedicated folder. Open [the local library](http://127.0.0.1:7331/) to see your host. It scans every 30 seconds and serves verified pieces even after you close the tab. For public use, set up HTTPS and share the host's URL. Users of the standalone HTML can add trusted addresses under **Hosts**. Browser-only swarms keep working without any host.

The host is a read-only HTTP source. It does not join Nostr or WebRTC and has no public registry. A browser can combine its pieces with peer downloads and seed verified data onward with consent. See the [operator guide](../host/README.md) for checksums, HTTPS, systemd and launchd.

A download can finish without a complete seed if the available sources collectively cover every piece. Each piece and the complete file must match their SHA-256 hashes. A match cannot prove who published the book or whether it is safe to open.

## Losing a connection or switching apps

**Keep the tab open while sharing.** A hidden tab may continue transferring. A browser or operating system can suspend it, which pauses downloads and uploads. Closing the tab stops seeding.

- **Connection lost.** Verified pieces stay in memory. OpenRead reconnects automatically and waits for a suitable source. You can cancel at any time.
- **Tab reloaded.** If browser storage survives, the same tab can recover a transfer started within the last 24 hours. OpenRead checks saved pieces again and requests only missing or damaged data. A new tab or a cleared session may start from scratch.
- **Download completed.** OpenRead hands the file to the browser and tries to keep a local copy. If the browser blocks the save, select **Download** again. Saved copies resume seeding only when you chose to share them.

The browser uses public signaling and STUN servers. There is no global catalog or TURN fallback. Restrictive networks may prevent peers from connecting. The swarm uses its own [protocol](../PROTOCOL.md) and does not accept magnet links or torrent files.

## Before opening a book

OpenRead checks the complete file before saving it or seeding it. Scan downloaded files with an up-to-date antivirus. The built-in checks can miss harmful content and reject legitimate books. CBR, KFX, some encrypted files and books with active content are blocked. See [file screening](../SECURITY.md#file-screening).

## Library and limits

Search by title or SHA-256. Combine genre, edition publication date, format and seed status filters. Use the single-seed filter to find books at risk of losing their last full source. English and Vietnamese are available, with light, dark and system themes.

| Limit           | Prototype 0.14.0                                                          |
| --------------- | ------------------------------------------------------------------------- |
| File size       | Up to 250 MiB                                                             |
| Sharing         | Up to 50 seeded books per browser tab. Rust has no fixed book count limit |
| Group           | Up to 10 participants                                                     |
| Downloads       | One active file per tab                                                   |
| File extensions | EPUB, PDF, TXT, MD, FB2, MOBI, AZW, AZW3, DJVU, DJV, CBZ, RTF, DOCX, ODT  |

The table shows up to 100 results at a time. **Previous** and **Next** move between loaded results. Search filters loaded books immediately. After 350 ms, searches of 3–192 characters also go to compatible hosts and volunteer peers, up to two hops away. Recipients can see and log your terms. Each host returns up to 50 matches across its index. Volunteers add up to 20 more. Refine the title or paste the full SHA-256. **Load more** adds another page for browsing and filters.

To help with searches this session, open **Hosts**, select **Help other peers search this session** and save. This allows query forwarding and direct introductions for files you already seed. Turn it off to close incoming introductions. The intermediary sees the search and connection ticket. Both endpoints still need a working direct path.

Large scans may need more memory than a mobile tab can provide. Both peers need version 0.13 or newer for files above 20 MiB.

Files retain their original format. Open them in your preferred app. Only distribute works you have permission to share.

## Release files

The [latest release](https://github.com/GarfDev/OpenRead/releases/latest) includes the standalone HTML, four native archives and `SHA256SUMS`. Each archive includes the host binary, service examples and license notices. The assets are unsigned. Check the hashes after downloading.
