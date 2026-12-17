# OpenRead Host

Run a read-only book source on Linux or macOS. The Rust executable includes the web app. The host can stay online after every browser tab closes. It serves an HTTP catalog and pieces to compatible OpenRead clients. It never signs in, announces itself to a registry or contacts another peer.

## Operator responsibility

You control the directory, distribution rights, network exposure and access restrictions. Anyone who can reach the unauthenticated API can copy the files. OpenRead cannot verify licenses or guarantee malware-free content. Run the host only with files you may redistribute. The software is provided as is under the included MIT license. See the [usage disclaimer](https://github.com/GarfDev/OpenRead/blob/master/DISCLAIMER.md).

## Install

Check the operating system and CPU with `uname -sm`. Download the matching archive and [SHA256SUMS](https://github.com/GarfDev/OpenRead/releases/latest/download/SHA256SUMS) from [GitHub Releases](https://github.com/GarfDev/OpenRead/releases/latest).

| Machine       | Archive                             |
| ------------- | ----------------------------------- |
| Linux x86_64  | `openread-host-linux-x86_64.tar.gz` |
| Linux aarch64 | `openread-host-linux-arm64.tar.gz`  |
| Apple silicon | `openread-host-macos-arm64.tar.gz`  |
| Intel Mac     | `openread-host-macos-x86_64.tar.gz` |

Linux packages use glibc and are built on Ubuntu 22.04. macOS packages are not notarized. If local policy requires a trusted local build, use the source instructions below.

Replace the filename in the first line as appropriate. Compare the computed hash with the matching line in SHA256SUMS before extracting.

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

Linux users can substitute `sha256sum` for `shasum -a 256`. The check command indexes files and exits without opening a socket. The last command runs in the foreground. Open <http://127.0.0.1:7331/> and look for **1 host**. Press Ctrl-C to stop.

**Only put files you are allowed to redistribute in the shared directory.** The API has no authentication and permits cross-origin reads. A local listener is not a privacy boundary against other web pages or local processes. Run as an unprivileged account with read-only access to a dedicated folder.

## ClamAV

The built-in format checks are always on. To require antivirus checks too, install and maintain a local [ClamAV daemon](https://docs.clamav.net/manual/Usage/Scanning.html) and use its configured Unix socket. For example, on a system with that socket path, run the following.

```sh
./openread-host --share "$HOME/OpenRead-books" --clamd /run/clamav/clamd.ctl
```

Grant the unprivileged host account access to the socket. Keep signatures updated and set ClamAV's stream and file limits to cover at least 250 MiB. The host uses INSTREAM to scan the same bytes it hashes. No book is sent to a cloud service. A detection, timeout, unavailable daemon or unexpected response excludes that file from the next catalog. Check the reported count and stderr even with `--check`.

With `--clamd`, every scan rechecks unchanged files too. The last published catalog stays active until the next scan finishes. Stop the service for immediate withdrawal. Without this flag only the [built-in checks](../SECURITY.md#file-screening) apply. No check can rule out every threat.

## Operation

| Option                  | Behavior                                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `--share DIRECTORY`     | Required. Reads regular files directly in this directory. Skips hidden entries, nested directories, symlinks, hard links and unsupported names. |
| `--listen IP:PORT`      | Defaults to `127.0.0.1:7331`. Binding to a public interface exposes the library to anyone who can connect.                                      |
| `--scan-seconds N`      | Defaults to 30. Allowed values are 2 through 86400. Unchanged files reuse their manifests unless ClamAV is enabled.                             |
| `--check`               | Reports the number of indexed books and exits.                                                                                                  |
| `--help` or `--version` | Shows usage or the installed version.                                                                                                           |

The host indexes all distinct supported books in the directory, with no fixed book count limit. Each file must be nonempty and at most **250 MiB**. Identical content counts once. The catalog is ordered by SHA-256 and served in pages of 50. The browser fetches one v2 summary page automatically. Choose **Load more** below the table to continue. Search covers the whole directory. Try `curl -fsS --data-raw 'sample' -H 'Content-Type: text/plain' http://127.0.0.1:7331/openread/v2/search`. Up to 50 results are returned. The read-only POST handler never writes files. Avoid logging query bodies in a reverse proxy.

The executable bundles SQLite FTS5. Its in-memory filename index is local to the host and is rebuilt on a changed catalog revision. During rebuild both snapshots may occupy memory. Each piece digest takes 32 bytes before wire encoding. Large catalogs still require memory proportional to the host’s own filenames and piece count.

The host scans one complete file at a time and retains metadata and piece hashes. It opens a file only to index it or read a requested 256 KiB piece, checks its identity and verifies the piece hash. Up to 32 piece reads can run at once. Available memory, disk speed and scan time still constrain the library. Rescans reuse unchanged entries unless ClamAV is enabled.

Removing or replacing a file stops new requests for the old copy, even before the next rescan. Browser catalog refreshes can add another 30 seconds. Already downloaded copies cannot be revoked.

The host provides no upload endpoint. Add or remove files on disk. For health checks use `curl --fail http://127.0.0.1:7331/healthz`. To inspect what is published use `curl --fail http://127.0.0.1:7331/openread/v1/catalog`.

## Share over the Internet

Keep the listener on loopback. Point a domain you control at the host, allow HTTPS through your firewall and put a reverse proxy in front of it. For example, a Caddy site can forward all requests to the host.

```caddyfile
books.example.org {
    reverse_proxy 127.0.0.1:7331
}
```

Replace the example domain, configure request limits for your bandwidth and check the public catalog. Send the HTTPS origin to a friend. Opening the URL loads the web app and discovers this host automatically. With the standalone HTML, choose **Hosts**, paste the URL and save. Addresses must be origins without paths or credentials. Public plain HTTP is unsupported by the browser client.

## Run in the background

The service examples are opt-in. Edit their absolute paths to match your installation. Avoid running two listeners on the same port.

- **Linux** — Install the binary in `/usr/local/bin`. Create a dedicated `openread` system user and group with read access to `/srv/openread/books`. Copy `service/openread-host.service` into `/etc/systemd/system/`. Run `sudo systemctl daemon-reload` and `sudo systemctl enable --now openread-host`. Inspect logs with `journalctl -u openread-host`. Stop it with `sudo systemctl disable --now openread-host`.
- **macOS** — Install the binary in `/usr/local/bin`. Give your user read access to `/usr/local/share/openread/books`. Copy `service/org.openread.host.plist` into `~/Library/LaunchAgents/`. Run `launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/org.openread.host.plist"`. Stop it with `launchctl bootout "gui/$(id -u)/org.openread.host"`. This agent runs during login sessions. A sleeping Mac cannot serve files.

## Build from source

From a checkout of the matching tag, install stable Rust and run the following commands at the repository root. The checked-in HTML is embedded at compile time. Rebuild the host after changing the HTML.

```sh
cargo test --locked --manifest-path host/Cargo.toml
cargo build --release --locked --manifest-path host/Cargo.toml
./host/target/release/openread-host --help
```

MIT. The release archive includes LICENSE and THIRD-PARTY.txt.
