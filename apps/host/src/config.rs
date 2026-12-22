use std::{net::SocketAddr, path::PathBuf, time::Duration};

const HELP: &str =
    "openread-host [--listen 127.0.0.1:7331] [--public-http] [--scan-seconds 30] [--upload-kib N] [--clamd SOCKET] [--index-peer ORIGIN] [--public-origin ORIGIN] [--p2p] [--no-discovery] [--check] --share DIRECTORY

Share supported books directly inside DIRECTORY. All clients that can reach
this endpoint can download them. You are responsible for the files you serve,
redistribution rights and network access. File checks cannot rule out malware.
HTTP defaults to the listener address and same-origin browser requests.
--public-http accepts any Host and Origin and enables cross-origin reads from any website.
Use it only for an intentionally public HTTP endpoint, including behind an HTTPS reverse proxy.
--upload-kib N shares 256–65536 KiB/s across HTTP and WebRTC book uploads.
One 256 KiB burst per process. Omit for unlimited rate. Excludes protocol overhead.
--clamd requires a clean scan via a local ClamAV Unix socket at each index pass.
--index-peer ORIGIN replicates public listings and exposes that origin in search results.
Nostr discovery is on by default. Relays and discovered hosts see your IP.
--p2p allows Internet peers to search and download this directory over WebRTC, even on loopback.
--public-origin ORIGIN announces your public HTTPS domain on Nostr.
--relay URL replaces the default relays. Repeat for multiple WSS relays.
--no-discovery disables Nostr. Explicit index peers still sync.
--replica-dir DIR --replica-bytes N --replicate ORIGIN SHA256 SIZE NAME
opts into durable sharing of each explicitly approved file. Repeat for each file.
Repeat the same digest, size and name with another trusted origin to approve a fallback.
Use a private 0700 directory outside the share. Remove a pin to stop serving it on restart.
--check indexes the directory and exits without opening a network socket.
For public HTTP access use a reverse proxy with HTTPS. Ctrl-C stops the host.";

pub struct Config {
    pub cache: Option<crate::cache::Plan>,
    pub dir: PathBuf,
    pub addr: SocketAddr,
    pub public_http: bool,
    pub period: Duration,
    pub upload_kib: Option<u32>,
    pub peers: Vec<String>,
    pub discovery: bool,
    pub p2p: bool,
    pub public_origin: Option<String>,
    pub relays: Vec<String>,
    pub check: bool,
    pub clamd: Option<PathBuf>,
}

pub fn parse(mut args: impl Iterator<Item = String>) -> Result<Option<Config>, String> {
    let mut cache = crate::cache::Options::default();
    let mut dir = None;
    let mut peers = std::collections::BTreeSet::new();
    let mut p2p = false;
    let mut public_http = false;
    let mut discovery = true;
    let mut public_origin = None;
    let mut relays = Vec::new();
    let mut addr = "127.0.0.1:7331".parse().unwrap();
    let mut seconds = 30u64;
    let mut upload_kib = None;
    let mut check = false;
    let mut clamd = None;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--help" | "-h" => {
                println!("{HELP}");
                return Ok(None);
            }
            "--version" | "-V" => {
                println!("openread-host {}", env!("CARGO_PKG_VERSION"));
                return Ok(None);
            }
            "--share" if dir.is_none() => {
                dir = Some(PathBuf::from(args.next().ok_or("Missing directory")?))
            }
            "--listen" => {
                addr = args
                    .next()
                    .ok_or("Missing address")?
                    .parse()
                    .map_err(|_| "Expected an IP:port")?
            }
            "--upload-kib" if upload_kib.is_none() => {
                let rate = args
                    .next()
                    .and_then(|n| n.parse::<u32>().ok())
                    .filter(|n| (256..=65536).contains(n))
                    .ok_or("Expected --upload-kib 256–65536")?;
                upload_kib = Some(rate);
            }
            "--scan-seconds" => {
                seconds = args
                    .next()
                    .ok_or("Missing interval")?
                    .parse()
                    .map_err(|_| "Invalid interval")?
            }
            "--clamd" if clamd.is_none() => {
                clamd = Some(PathBuf::from(args.next().ok_or("Missing ClamAV socket")?))
            }
            "--replica-dir" if cache.dir.is_none() => {
                cache.dir = Some(PathBuf::from(
                    args.next().ok_or("Missing replica directory")?,
                ))
            }
            "--replica-bytes" if cache.bytes.is_none() => {
                cache.bytes = Some(
                    args.next()
                        .ok_or("Missing quota")?
                        .parse()
                        .map_err(|_| "Invalid replica quota")?,
                )
            }
            "--replicate" => cache.pin(&mut args)?,
            "--index-peer" => {
                let base = crate::replicas::origin(&args.next().ok_or("Missing index peer")?)?;
                if !peers.insert(base) {
                    return Err("Duplicate index peer".into());
                }
            }
            "--public-http" if !public_http => public_http = true,
            "--p2p" if !p2p => p2p = true,
            "--no-discovery" => discovery = false,
            "--public-origin" if public_origin.is_none() => {
                public_origin = Some(crate::discovery::public_origin(
                    &args.next().ok_or("Missing public origin")?,
                )?);
            }
            "--relay" => {
                let relay = args.next().ok_or("Missing relay")?;
                let uri: ureq::http::Uri = relay.parse().map_err(|_| "Invalid relay")?;
                let local = matches!(uri.host(), Some("localhost" | "127.0.0.1" | "[::1]"));
                if uri.host().is_none()
                    || relay.contains(['@', '#', '?'])
                    || !(uri.scheme_str() == Some("wss")
                        || (local && uri.scheme_str() == Some("ws")))
                {
                    return Err("Expected WSS relay or WS loopback".into());
                }
                relays.push(relay);
            }
            "--check" => check = true,
            _ => return Err(format!("Unknown or duplicate argument: {arg}")),
        }
    }
    if !(2..=86400).contains(&seconds) {
        return Err("Scan interval must be 2–86400 seconds".into());
    }
    if !discovery && (p2p || public_origin.is_some() || !relays.is_empty()) {
        return Err("Discovery options conflict with --no-discovery".into());
    }
    let dir = dir.ok_or("Choose a dedicated directory with --share DIRECTORY")?;
    Ok(Some(Config {
        cache: cache.finish()?,
        dir,
        peers: peers.into_iter().collect(),
        discovery,
        p2p,
        public_origin,
        relays,
        addr,
        public_http,
        period: Duration::from_secs(seconds),
        upload_kib,
        check,
        clamd,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(items: &[&str]) -> impl Iterator<Item = String> {
        items.iter().map(|s| s.to_string())
    }

    #[test]
    fn upload_limit_is_optional_and_bounded() {
        let cfg = |values: &[&str]| parse(args(&["--share", "books"]).chain(args(values)));
        assert_eq!(cfg(&[]).unwrap().unwrap().upload_kib, None);
        for value in ["256", "65536"] {
            assert_eq!(
                cfg(&["--upload-kib", value]).unwrap().unwrap().upload_kib,
                Some(value.parse().unwrap())
            );
        }
        for value in ["0", "255", "65537", "none"] {
            assert!(cfg(&["--upload-kib", value]).is_err());
        }
        assert!(cfg(&["--upload-kib", "256", "--upload-kib", "512"]).is_err());
    }

    #[test]
    fn defaults_to_loopback_and_requires_an_explicit_directory() {
        assert!(parse(args(&[])).is_err());
        let cfg = parse(args(&["--share", "books"])).unwrap().unwrap();
        assert!(cfg.addr.ip().is_loopback());
        assert_eq!(cfg.period, Duration::from_secs(30));
        assert!(!cfg.check);
        assert!(cfg.discovery);
        assert!(!cfg.public_http);
        assert!(!cfg.p2p);
        assert!(parse(args(&["--share", "test", "--p2p", "--no-discovery"])).is_err());
        assert!(
            parse(args(&["--share", "test", "--p2p"]))
                .unwrap()
                .unwrap()
                .p2p
        );
        assert!(cfg.public_origin.is_none());
        assert!(cfg.clamd.is_none());
    }

    #[test]
    fn public_http_is_independent_of_discovery_and_p2p() {
        let cfg = parse(args(&[
            "--share",
            "books",
            "--public-http",
            "--no-discovery",
        ]))
        .unwrap()
        .unwrap();
        assert!(cfg.public_http && !cfg.discovery && !cfg.p2p);
        for flags in [
            &["--p2p"][..],
            &["--relay", "ws://127.0.0.1:1234"],
            &["--public-origin", "https://books.example"],
        ] {
            let cfg = parse(args(&["--share", "books"]).chain(args(flags)))
                .unwrap()
                .unwrap();
            assert!(cfg.discovery && !cfg.public_http);
            assert!(
                parse(args(&["--share", "books", "--no-discovery"]).chain(args(flags))).is_err()
            );
        }
    }

    #[test]
    fn validates_scan_interval_in_check_mode() {
        for (value, valid) in [("1", false), ("2", true), ("86400", true), ("86401", false)] {
            let result = parse(args(&[
                "--check",
                "--share",
                "books",
                "--scan-seconds",
                value,
            ]));
            assert_eq!(result.is_ok(), valid);
            if valid {
                assert!(result.unwrap().unwrap().check);
            }
        }
    }

    #[test]
    fn rejects_ambiguous_share_or_scanner_configuration() {
        for flag in ["--share", "--clamd"] {
            assert!(
                parse(args(&[
                    "--share", "books", "--clamd", "socket", flag, "other"
                ]))
                .is_err()
            );
        }
    }
}
