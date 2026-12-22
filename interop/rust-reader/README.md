# Rust direct reader for browser volunteers

This loopback example receives a synthetic TXT file from a willing Chrome peer. Rust implements [room v3 frames](../../protocol/browser-transport.md), [catalog and file operations](../../protocol/browser-wire.md) and [UPP selection](../../protocol/unified.md). The existing [Node adapter](../browser/transport.mjs) handles signed discovery, identity checks and a separate blank Chrome page for WebRTC. It announces readiness and pipes one base64 frame per line. The reader imports no app, SDK or Python code.

## Reproduce

Use Rust with edition 2024, Node 24, installed Chrome and the populated offline caches. Run from the repository root. The unit tests use [shared vectors](../../protocol/vectors/browser.json). The demo needs the installed dependencies of interop/browser and a loopback-only OS sandbox. On the macOS lab machine, use the existing local.sb profile and separate output directory.

```sh
export CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/release/openread-v1-evidence/unified-peer/se/target"
cargo test --manifest-path interop/rust-reader/Cargo.toml --locked --offline
cargo build --manifest-path interop/rust-reader/Cargo.toml --locked --offline
SB="$PWD/release/openread-v1-evidence/acceptance-a0b62c3/se/local.sb"
OPENREAD_RUST_READER="$CARGO_TARGET_DIR/debug/openread-rust-reader" \
  sandbox-exec -f "$SB" node interop/browser/publisher-test.mjs OpenRead.html
```

Use an older standalone browser file with `EXPECT_LOOKUP=find` in the same environment. This checks the observed selection. A numeric `upp:1` on a volunteering compact catalog selects `lookup`. A legacy volunteer receives only `find` with `leaf:true`. The reader declines a nonvolunteer and never retries a refusal through another operation. Omit OPENREAD_RUST_READER to keep the default Python reader.

The harness publishes “Vườn độc lập” through the UI, supplies the query “vuon doc lap” and the ISBN, and checks the receipt against its own data. Expect three verified pieces totaling 524325 bytes, SHA-256 `171929fc88d817ab5cdbecbfdbb3545d2575b33144c1cec0afaf9c3bb28e0656`. After Stop seeding the reader requires a catalog omitting the digest, empty fresh searches and explicit refusals for manifest and piece. A disconnect fails the check.

## Run the reader separately

With an already approved synthetic publisher and loopback relay in the same lab, set PORT to its port. Keep the sandbox and output variables above. The working directory must contain the adapter and its blank page.

```sh
cd interop/browser
sandbox-exec -f "$SB" "$CARGO_TARGET_DIR/debug/openread-rust-reader" \
  "ws://127.0.0.1:${PORT}/reader" "vuon doc lap" --fetch --isbn 0-306-40615-2 --watch
```

Fetch requires explicit `--fetch`. Omit `--isbn` for title search alone. With `--watch`, stop sharing within 15 seconds of the verification receipt. Queries are visible to the selected peer. The reader sends an empty catalog, pins one matching digest, filename and size, verifies each piece and streams the bytes into the whole-file hash. It never saves or advertises the received file.

This example accepts one compact volunteer, one ASCII-named .txt up to 4 MiB, one bulk message at a time and one connection attempt. It does not implement a native WebRTC stack, native host RPC, multi-source retries, routing or replication.
