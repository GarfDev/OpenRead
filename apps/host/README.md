# OpenRead Host

The Rust host serves the web app, catalog and book pieces over HTTP on Linux and macOS. It discovers public libraries through Nostr by default. The host works without a browser or a central registry.

> Anyone who can reach the API can download files. Since 0.20 the browser must use the same origin unless you pass `--public-http`. This check does not authenticate clients. Run the host as an unprivileged user with read-only access to a dedicated folder. Share only books you may redistribute. [Operator responsibilities](https://github.com/GarfDev/OpenRead/blob/master/DISCLAIMER.md)

## Public WebRTC sharing

WebRTC search requires v0.16.0 or later on both ends. Use a host at v0.23.1 or later for the full ICE data channel fix. Prepare a dedicated directory containing only files you have permission to distribute.

```sh
./openread-host --share ./public-books --p2p
```

Anyone who connects can search and download indexed files, including new files added on later scans. Loopback binding protects only the HTTP listener. Leave off `--p2p` to keep the previous behavior. For a private local catalog, run `./openread-host --share ./public-books --no-discovery`. Combining `--p2p` with `--no-discovery` is rejected. `--check` exits before opening sockets. If another process uses port 7331, add `--listen 127.0.0.1:0` for an unused local port.

Open the standalone HTML in Chrome with **Hosts → Find public WebRTC hosts** checked. Look for **Rust · WebRTC**. From v0.18 the browser shares a 32 MiB automatic metadata budget across discovered RTC hosts. Connected clients are limited by available resources. For larger catalogs or older clients, search using at least three characters or add the HTTPS host to browse the entire library. The source key prefix appears under each matching book. The browser retries your current search when a host joins or its index changes. No domain, public HTTP address, manual port forwarding or browser on the sharing machine is required.

The host sends signed presence every 15 seconds. Discovery needs a shared Nostr relay and a reasonably accurate clock. A browser can supply its own TURN relay for new connections. The Rust host still needs a usable UDP path. The [HTTPS option](#share-over-the-internet) remains available. Ctrl-C stops the process.

## Install

Check the operating system and CPU with `uname -sm`. Download the matching archive and `SHA256SUMS` from the same [GitHub release](https://github.com/GarfDev/OpenRead/releases).

| Machine       | Archive                             |
| ------------- | ----------------------------------- |
| Linux x86_64  | `openread-host-linux-x86_64.tar.gz` |
| Linux aarch64 | `openread-host-linux-arm64.tar.gz`  |
| Apple silicon | `openread-host-macos-arm64.tar.gz`  |
| Intel Mac     | `openread-host-macos-x86_64.tar.gz` |

Linux packages use glibc and are built on Ubuntu 22.04. macOS packages are not notarized. If local policy requires a trusted local build, use the source instructions below.

In the download directory, set `archive` to the exact filename. Continue only if the first block prints **Verified**. On Linux you can substitute `sha256sum` for `shasum -a 256`.

```sh
archive=openread-host-linux-x86_64.tar.gz
expected=$(awk -v f="$archive" '$2 == f {print $1}' SHA256SUMS)
actual=$(shasum -a 256 "$archive") && test "${actual%% *}" = "$expected" && echo "Verified $archive"
```

Extract into a new directory. The archive includes `openread-host`, `README.md`, `LICENSE`, `DISCLAIMER.md`, `THIRD-PARTY.txt` and both templates under `service/`. The browser app is embedded in the binary.

```sh
mkdir -p "$HOME/OpenRead-books" &&
  mkdir openread-bin &&
  tar -xzf "$archive" -C openread-bin &&
  cd openread-bin &&
  ./openread-host --version &&
  ./openread-host --check --share "$HOME/OpenRead-books" &&
  ./openread-host --share "$HOME/OpenRead-books"
```

`--check` scans the directory without opening a socket. The last command starts the host in the foreground. Visit <http://127.0.0.1:7331/>. Press Ctrl-C to stop.

## Book titles

To display a title that differs from the filename, put an optional UTF-8 `openread.json` in the shared directory. Use exact filenames as keys.

```json
{
  "scan_001.pdf": "The Orchard",
  "vol-02.epub": {
    "title": "Vườn cây",
    "originalTitle": "The Orchard",
    "author": "A. Writer",
    "language": "vi",
    "publisher": "Example Press",
    "year": 2025
  }
}
```

Each value can be a title string or an object with optional fields. Add `"isbn"` as a string for an ISBN-10 or ISBN-13. The host checks its checksum and indexes the ISBN-13. Use language codes such as `en` or `pt-BR` and an integer year from 1 to 9999. The normalized edition fields together may occupy up to 380 bytes of compact UTF-8 JSON, excluding the title.

All these fields are public. To group translations, use the same author and original title. Search matches titles, authors, ISBNs, filenames and full digests.

The next scan updates the catalog and search index. The browser still saves `scan_001.pdf`. The host never serves the mapping file. Use plain strings of up to 160 UTF-16 units without surrounding whitespace, control characters or directional overrides.

If the map is missing or unreadable, the browser shows filenames without their final extension. The host ignores invalid titles and rejects symlinks and hard links to the map.

## ClamAV

To add antivirus scanning to the [built-in checks](https://github.com/GarfDev/OpenRead/blob/master/SECURITY.md#file-screening), pass the Unix socket of your local [ClamAV daemon](https://docs.clamav.net/manual/Usage/Scanning.html).

```sh
./openread-host --share "$HOME/OpenRead-books" --clamd /run/clamav/clamd.ctl
```

Grant the host account access to the socket. Keep signatures current and allow at least 250 MiB for both stream and file limits. The host sends the same bytes it hashes to ClamAV over INSTREAM, including unchanged files on each scan.

A detection, timeout, unavailable daemon or unexpected reply excludes the file from the next catalog. Check stderr and the book count even with `--check`. The previous catalog remains live until the scan finishes. Stop the host for immediate withdrawal. Scanning can miss malware.

## Operation

| Option                  | Behavior                                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `--share DIRECTORY`     | Required. Reads regular files directly in this directory. Skips hidden entries, nested directories, symlinks, hard links and unsupported names. |
| `--listen IP:PORT`      | Defaults to `127.0.0.1:7331`. Binding to a public interface exposes the library to anyone who can connect.                                      |
| `--scan-seconds N`      | Defaults to 30. Allowed values are 2 through 86400. Unchanged files reuse their manifests unless ClamAV is enabled.                             |
| `--upload-kib N`        | Optional aggregate book upload rate in KiB/s for this host process. Accepts integers from 256 to 65536. Omit for unlimited rate.                |
| `--check`               | Reports the number of indexed books and exits.                                                                                                  |
| `--help` or `--version` | Shows usage or the installed version.                                                                                                           |

### Shared book upload rate

Add `--upload-kib 256` to your existing host command to share 256 KiB/s across **all** HTTP and WebRTC readers. No sharing or network options change. One piece (up to 256 KiB) can start immediately, including after idle time or a restart. Each process has its own allowance.

The host reserves the piece length before reading, including retries and short final pieces. An interrupted read may still count. The 32 read slots include requests waiting for credit. A full queue or a wait over seven seconds returns HTTP 503 or an unavailable piece over RTC. Waiting leaves the catalog free for withdrawals. This limits admission of book bytes. Transport buffers, headers, signaling, catalog traffic and other processes can change the rate seen on the network.

### Neighbor indexes

Running with just `--share` subscribes to Nostr and indexes reachable public libraries. Relays and those libraries see the host’s IP. No address is announced by default.

| Option                                      | Effect                                                                                                                                    |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `--public-origin https://books.example.org` | Announce your HTTPS domain once a minute. Set up [HTTPS](#share-over-the-internet) first. This does not open a port or configure a proxy. |
| `--index-peer ORIGIN`                       | Keep a specific catalog in the refresh schedule. Repeat for any number of origins. HTTPS is required outside loopback.                    |
| `--relay wss://relay.example.org`           | Replace the default relays. Repeat to use multiple relays. Plain WS works only on loopback for testing.                                   |
| `--no-discovery`                            | Skip Nostr and sync only explicit index peers. Omit all `--index-peer` options to serve just your library.                                |

No peer or book count truncates a replica. The host imports 50 summaries per page into a temporary SQLite index. Up to eight pages can be in flight across all sources. A source can take longer than 15 seconds to load. Each request has an eight-second timeout. Unchanged catalogs require one page per refresh. Refreshes follow the scan interval up to 30 seconds between attempts.

Allow temporary disk space for current and incoming revisions. Imports stop if less than 256 MiB is available. A failed refresh withdraws that source. Discovered peers expire roughly three minutes after their announcements stop. An interrupted process may leave temporary files behind.

Search shows one example title per matching host, five hosts per page. **More matching hosts** retrieves another page. **Review host** lets you inspect the destination before connecting. Only the original source serves the files.

### Catalog and memory

The host scans one file at a time, accepts 1 byte to 250 MiB and groups identical content by SHA-256. There is no fixed book count limit. Budget 32 bytes per 256 KiB piece for hashes, plus file metadata and the in-memory SQLite FTS5 index. Old and new indexes can coexist during a rebuild.

The host opens a checked handle for each piece, verifies the hash and closes the handle. It allows 32 concurrent reads. Removing or replacing a file stops new reads of the old copy immediately. The browser can take another 30 seconds after a rescan to update its listings.

Remote index databases share 512 MiB per process, including imports and snapshots still in use. Keep free space for temporary files and logs. A low file descriptor or memory reading can defer new RTC handshakes without closing active transfers. Configure service quotas and monitor disk usage, file descriptors and resident memory.

### HTTP checks

The v2 catalog lists 50 summaries per page in SHA-256 order. Search covers the full index and returns up to 50 matches. Keep search bodies out of proxy logs. Add and remove books on disk. The API accepts no uploads.

```sh
base=http://127.0.0.1:7331
curl -fsS "$base/healthz"
curl -fsS "$base/openread/v2/catalog"
curl -fsS -H 'Content-Type: text/plain' --data-raw 'sample' "$base/openread/v2/search"
```

## Share over the Internet

### HTTPS endpoint

Keep the host on loopback. To accept a proxy hostname or requests from standalone HTML, explicitly add `--public-http` to the host command. This permits all website origins, including file URLs. Restrict the hostname, access and rate at your proxy. The separate `--p2p` path bypasses proxy controls. Point your domain at the machine, allow HTTPS through the firewall and configure a reverse proxy. For Caddy, replace `books.example.org` with your domain.

```caddyfile
books.example.org {
    reverse_proxy 127.0.0.1:7331
}
```

Set request limits for your bandwidth and check the public catalog. Share the HTTPS origin without a path or credentials. Opening it loads the app and the host catalog. Standalone HTML users can add it under **Hosts**.

## Run in the background

Install the binary in `/usr/local/bin` and adjust the absolute paths in the service files. Use `service/` in an extracted package or `apps/host/service/` from the repository root. Both templates keep discovery on by default. Add `--no-discovery` to the host arguments to opt out. Stop any foreground instance using the same port.

### Linux

Give the `openread` system user and group read access to `/srv/openread/books`. Copy `service/openread-host.service` into `/etc/systemd/system/`.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now openread-host
journalctl -u openread-host
```

To stop and disable the service, run `sudo systemctl disable --now openread-host`.

### macOS

Give your user read access to `/usr/local/share/openread/books`. Copy `service/org.openread.host.plist` into `~/Library/LaunchAgents/`. The agent runs during login sessions and cannot serve files while the Mac sleeps.

```sh
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/org.openread.host.plist"
```

To stop it, run `launchctl bootout "gui/$(id -u)/org.openread.host"`.

## Build from source

From a checkout of the matching tag, install stable Rust and run the following commands at the repository root. The checked-in `OpenRead.html` is embedded at compile time. For browser edits, run `npm ci --ignore-scripts` with Node 24 and then `npm run build` before compiling Rust. For scanner changes, run `npm run build:screen` with the wasm32-unknown-unknown target installed before the browser build. Use the default Cargo target directory for these commands.

```sh
cargo test --workspace --locked --manifest-path apps/host/Cargo.toml
cargo build --release --locked --manifest-path apps/host/Cargo.toml
./apps/host/target/release/openread-host --help
```

For packaging, run `mkdir package` at the repository root and run `(cd apps/host && node notices.mjs) > package/THIRD-PARTY.txt` with Node 24 on the build platform. Use `apps/host/README.md` as the package README. See `.github/workflows/host.yml` in the source tree for the archive layout.

## Search under resource pressure

During an index rebuild the host checks for severe memory or file descriptor pressure before opening SQLite, every 4,096 listings and before committing. If it defers indexing, the updated catalog, exact SHA-256 lookups and authorized file reads remain available. Text search can return HTTP 503 or an unavailable response over WebRTC. Free resources and retry after the next scan. A complete index with unchanged metadata can be reused.

Leave room for two index generations during a healthy rescan. The pressure checks are best effort and depend on OS signals. The neighboring catalog storage limit does not cap process memory.

## Durable file copies

Discovery and neighbor indexes never authorize file replication. To keep a specific file available after its source goes offline, verify redistribution rights and obtain the exact filename, byte length and lowercase SHA-256 independently. Run the host under a dedicated account. Give it read-only access to the share and write access to a separate, private directory with mode 0700. Keep their parent directories under trusted ownership.

```sh
./openread-host --share "$SHARE" --replica-dir "$CACHE" --replica-bytes 67108864 \
  --replicate "$TRUSTED_ORIGIN" "$SHA256" "$BYTES" "$FILENAME"
```

Each additional `--replicate` approves one file for download from that HTTPS origin (HTTP only on loopback) and public distribution through the enabled host transports. Treat the origin as trusted operator input. The source sees requests for that digest. The host checks the manifest, pieces, full digest, local screening and any configured ClamAV scan. A verified file is committed without replacing an existing file. On startup it can be verified and served without the origin. A matching file in the regular share takes priority.

To authorize a backup source, repeat the exact digest, size and filename with another trusted origin. Each origin can learn which file you request. For example, add the following option to the command above.

```sh
--replicate "$BACKUP_ORIGIN" "$SHA256" "$BYTES" "$FILENAME"
```

Since 0.29, an explicit default port and an omitted port count as the same origin. Remove duplicate pins such as `https://books.example` and `https://books.example:443` before upgrading.

The host reserves the file size once. It tries one approved origin per file per scan, in command-line order. After a failure, it waits at least three seconds before the next distinct origin. Each attempt fetches a fresh manifest and all pieces from that origin. Pins with fewer configured sources go first. The number of origins cannot establish how many independent copies exist. Restarting resets the retry schedule. Older hosts reject repeated digests, so remove backup entries before rolling back and keep the primary only if still authorized.

Stop the process and restart without **any** entries for that digest to withdraw it. To disable all copies, omit all three options. An upstream withdrawal does not remove the local pin. Withdraw the copy yourself if your permission ends. Removing a pin leaves bytes on disk and does not withdraw files independently shared from the main directory. Inspect the cache offline before cleaning it. Stale, corrupt and interrupted files also count against the quota. A corrupt destination blocks replacement until the operator resolves it. The quota covers logical file lengths. Allow extra disk space for filesystem overhead, memory for verification and network capacity for retries. After each failed round, the host waits 30 seconds, doubling the delay up to one hour. A fetch stops starting requests after five minutes.

## Replacing the share directory

Since 0.23 the host holds the original share directory open for its lifetime. A symlink at the final directory component is refused. Keep the share and its parent directories stable. Replacing one can make checks fail and withdraw the catalog on rescan. After a deliberate replacement, stop the host, review the new directory and restart. Editing individual files in the same directory still follows the regular rescan cycle.
