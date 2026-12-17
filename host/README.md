# OpenRead Host

The Rust host serves the web app, catalog and book pieces over HTTP on Linux and macOS. It runs independently of browser tabs and never joins WebRTC or advertises itself to a registry.

> Anyone who can reach the API can download files. It allows cross-origin reads, even on loopback. Run the host as an unprivileged user with read-only access to a dedicated folder. Share only books you may redistribute. [Operator responsibilities](https://github.com/GarfDev/OpenRead/blob/master/DISCLAIMER.md)

## Install

Check the operating system and CPU with `uname -sm`. Download the matching archive and [SHA256SUMS](https://github.com/GarfDev/OpenRead/releases/latest/download/SHA256SUMS) from [GitHub Releases](https://github.com/GarfDev/OpenRead/releases/latest).

| Machine       | Archive                             |
| ------------- | ----------------------------------- |
| Linux x86_64  | `openread-host-linux-x86_64.tar.gz` |
| Linux aarch64 | `openread-host-linux-arm64.tar.gz`  |
| Apple silicon | `openread-host-macos-arm64.tar.gz`  |
| Intel Mac     | `openread-host-macos-x86_64.tar.gz` |

Linux packages use glibc and are built on Ubuntu 22.04. macOS packages are not notarized. If local policy requires a trusted local build, use the source instructions below.

Set `archive` to your download. Check the digest against `SHA256SUMS` before extracting. On Linux you can substitute `sha256sum` for `shasum -a 256`.

```sh
archive=openread-host-linux-x86_64.tar.gz
shasum -a 256 "$archive"
grep -F "  $archive" SHA256SUMS
mkdir -p openread-bin "$HOME/OpenRead-books"
tar -xzf "$archive" -C openread-bin
cd openread-bin
./openread-host --version
./openread-host --check --share "$HOME/OpenRead-books"
./openread-host --share "$HOME/OpenRead-books"
```

`--check` scans the directory without opening a socket. The last command starts the host in the foreground. Visit <http://127.0.0.1:7331/>. Press Ctrl-C to stop.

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
| `--check`               | Reports the number of indexed books and exits.                                                                                                  |
| `--help` or `--version` | Shows usage or the installed version.                                                                                                           |

### Neighbor indexes

To index a second public library, supply its origin at startup.

```sh
./openread-host --share "$HOME/OpenRead-books" --index-peer https://books.example.org
```

Repeat `--index-peer` for up to five public origins. HTTPS is required outside loopback. Each origin and a matching filename become visible to anyone who can search this host. Only list libraries intended for public discovery.

The host refreshes each neighbor independently at the scan interval, capped at 30 seconds between attempts. It copies up to the first 2,000 summaries in digest order into an in-memory SQLite FTS5 index. An unchanged revision needs one page. A failed refresh removes that neighbor’s results. The local library has no such count limit.

Search runs locally. The browser offers **Review host** before connecting to another origin. Downloads go to the original host. A replica holds no file data and cannot serve a book if the source goes offline.

### Catalog and memory

The host scans one file at a time, accepts 1 byte to 250 MiB and groups identical content by SHA-256. There is no fixed book count limit. Budget 32 bytes per 256 KiB piece for hashes, plus file metadata and the in-memory SQLite FTS5 index. Old and new indexes can coexist during a rebuild.

The host opens a checked handle for each piece, verifies the hash and closes the handle. It allows 32 concurrent reads. Removing or replacing a file stops new reads of the old copy immediately. The browser can take another 30 seconds after a rescan to update its listings.

### HTTP checks

The v2 catalog lists 50 summaries per page in SHA-256 order. Search covers the full index and returns up to 50 matches. Keep search bodies out of proxy logs. Add and remove books on disk. The API accepts no uploads.

```sh
base=http://127.0.0.1:7331
curl -fsS "$base/healthz"
curl -fsS "$base/openread/v2/catalog"
curl -fsS -H 'Content-Type: text/plain' --data-raw 'sample' "$base/openread/v2/search"
```

## Share over the Internet

Keep the host on loopback. Point your domain at the machine, allow HTTPS through the firewall and configure a reverse proxy. For Caddy, replace `books.example.org` with your domain.

```caddyfile
books.example.org {
    reverse_proxy 127.0.0.1:7331
}
```

Set request limits for your bandwidth and check the public catalog. Share the HTTPS origin without a path or credentials. Opening it loads the app and the host catalog. Standalone HTML users can add it under **Hosts**.

## Run in the background

Install the binary in `/usr/local/bin` and adjust the absolute paths in the service files. Stop any foreground instance using the same port.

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

From a checkout of the matching tag, install stable Rust and run the following commands at the repository root. The checked-in HTML is embedded at compile time. Rebuild the host after changing the HTML.

```sh
cargo test --locked --manifest-path host/Cargo.toml
cargo build --release --locked --manifest-path host/Cargo.toml
./host/target/release/openread-host --help
```

MIT. The release archive includes LICENSE and THIRD-PARTY.txt.
