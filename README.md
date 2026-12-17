# OpenRead

**Find a book, download the original file, and help the next person get it.** OpenRead is a peer-to-peer library that runs in a browser tab. Each participant chooses which books to share. Books come from connected browsers and optional, independently operated Rust hosts.

[Download OpenRead.html](https://github.com/GarfDev/OpenRead/releases/latest/download/OpenRead.html) · [Linux and macOS hosts](https://github.com/GarfDev/OpenRead/releases/latest) · [Tiếng Việt](docs/vi.md) · [Protocol](PROTOCOL.md) · [Privacy](SECURITY.md) · [MIT license](LICENSE)

![Two peers send pieces of an EPUB to a browser over WebRTC. The browser checks the file hash, saves it and can optionally seed it to a third peer.](docs/flow.svg)

## Try it with a friend

1. **Open the app.** Download [OpenRead.html](https://github.com/GarfDev/OpenRead/releases/latest/download/OpenRead.html) from GitHub Releases and open the saved file in desktop Chrome. It contains the app and three sample stories. No account, installation or build step is required.
2. **Bring a second peer online.** Use **Invite a friend** to send a clean copy of the app. Open it on the second device. Both tabs join the same public network automatically. The top-left indicator shows the number of connected peers and relays.
3. **Share a sample.** On the first device, choose **Share a book → Use the sample collection**. Confirm the sharing rights and start seeding. Keep that tab open.
4. **Download it.** On the second device, search for **Three Short Stories** and select **Download**. Leave the sharing box unchecked for a download only. The browser receives the original file after verification.

> Opening the app contacts public Nostr relays and STUN servers. They and other participants may see your IP address. A copy sent to a friend joins the public network, so anyone connected to you can request books you seed. See [Security and privacy](SECURITY.md).

## Keep books available with OpenRead Host

[**Get the native host**](https://github.com/GarfDev/OpenRead/releases/latest) for Linux or macOS on Intel/AMD x86-64 or ARM64. Extract the archive for your machine and run the binary from its folder. The Rust executable includes the web app and runs without a browser, Node.js or a Rust toolchain.

```sh
mkdir -p "$HOME/OpenRead-books"
./openread-host --share "$HOME/OpenRead-books"
```

Put only redistributable books in that dedicated folder. Open [the local library](http://127.0.0.1:7331/) to see your host. It scans every 30 seconds and serves verified pieces even after you close the tab. For public use, set up HTTPS and share the host's URL. Users of the standalone HTML can add trusted addresses under **Hosts**. Browser-only swarms keep working without any host.

The host is a read-only HTTP source. It does not join Nostr or WebRTC and has no public registry. A browser can combine its pieces with peer downloads and seed verified data onward with consent. See the [operator guide](host/README.md) for checksums, HTTPS, systemd and launchd.

## How a download works

| Stage            | What happens                                                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discovery        | Nostr relays exchange connection signals. STUN helps browsers find a direct route. Connected peers exchange their catalogs.                                                            |
| Transfer         | WebRTC data channels carry the file directly between peers. The downloader requests up to four 256 KiB pieces at once, prioritizing those with the fewest sources.                     |
| Verification     | OpenRead checks the SHA-256 of each piece and the complete file. A matching digest establishes byte integrity. It cannot establish who published the book or whether the file is safe. |
| Optional seeding | If you opt in, other peers can request verified pieces while you download. Select the title and choose **Stop seeding** to withdraw your copy.                                         |

A book can finish downloading with zero complete seeds if connected peers collectively have every piece. If even one piece is unavailable, the download waits. A relay cannot supply it.

## Losing a connection or switching apps

**Keep the tab open while sharing.** A hidden tab may continue transferring. A browser or operating system can suspend it, which pauses downloads and uploads. Closing the tab stops seeding.

- **Connection lost.** Verified pieces stay in memory. OpenRead reconnects automatically and waits for a suitable source. You can cancel at any time.
- **Tab reloaded.** If browser storage survives, the same tab can recover a transfer started within the last 24 hours. OpenRead checks saved pieces again and requests only missing or damaged data. A new tab or a cleared session may start from scratch.
- **Download completed.** OpenRead hands the file to the browser and tries to keep a local copy. If the browser blocks the save, select **Download** again. Saved copies resume seeding only when you chose to share them.

There is no required central server, global catalog or TURN fallback. Restrictive networks may prevent peers from connecting. The swarm uses its own [protocol](PROTOCOL.md) and does not accept magnet links or torrent files.

## Library and limits

Search by title or SHA-256. Combine genre, edition publication date, format and seed status filters. Use the single-seed filter to find books at risk of losing their last full source. English and Vietnamese are available, with light, dark and system themes.

| Limit           | Prototype 0.11.0                                                                   |
| --------------- | ---------------------------------------------------------------------------------- |
| File size       | Up to 20 MiB                                                                       |
| Sharing         | Up to 50 complete books per tab or Rust host                                       |
| Group           | Up to 10 participants                                                              |
| Downloads       | One active file per tab                                                            |
| File extensions | EPUB, PDF, TXT, MD, FB2, MOBI, AZW, AZW3, KFX, DJVU, DJV, CBZ, CBR, RTF, DOCX, ODT |

Files retain their original format. Open them in your preferred app. Only distribute works you have permission to share.

## Browser checks

The automated tests use synthetic files in isolated rooms on a single Mac. Independent networks and mobile operating systems can behave differently.

| Environment                                   | Coverage                                                                                             |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Desktop Chrome                                | Multi-source download, partial seeding, interruption, a hidden seeder and a 35-second browser freeze |
| Playwright Firefox and WebKit                 | Transfer from Chrome, source loss, reconnection and reopening saved files                            |
| WebKit with iPad touch and viewport emulation | Portrait and landscape, touch controls, same-tab reload and recovery of a damaged piece              |
| Physical iPad running Safari                  | **Unverified.** Use a trusted HTTPS copy for the [device check](CONTRIBUTING.md#physical-ipad).      |

## Release files

The [latest release](https://github.com/GarfDev/OpenRead/releases/latest) includes the standalone HTML, four native archives and `SHA256SUMS`. Each archive includes the host binary, service examples and license notices. The assets are unsigned. Check the hashes after downloading.

## Build and verify

Use Node.js 24 and npm. The checked-in HTML is built from the sources in this repository. These commands install the locked dependencies, check formatting, run ESLint and unit tests, and rebuild the standalone file.

```sh
npm ci --ignore-scripts
npm run check
git diff --exit-code -- OpenRead.html
```

Run `npm run test:ui` with desktop Chrome for offline browser tests. The [contributing guide](CONTRIBUTING.md) describes the separate, opt-in P2P tests, which contact public infrastructure. To serve the app from a static HTTPS origin, use the built HTML as `index.html`. Only the app needs to be served.

## License

[MIT](LICENSE) covers the OpenRead code, documentation and included sample stories. Bundled dependencies retain their license notices. Rights to third-party books remain with their respective owners.
