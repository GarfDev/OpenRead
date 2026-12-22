mod cache;
mod clamd;
mod config;
mod discovery;
mod edition;
mod http;
mod library;
mod replicas;
mod rtc;
mod search;
mod signaling;
mod upload;

use config::Config;
use http::Host;
use library::{Books, Share};
use std::{env, io, sync::Arc};
use tokio::{net::TcpListener, signal, task};

async fn shutdown(cache: Option<Arc<cache::Cache>>) {
    let mut term =
        signal::unix::signal(signal::unix::SignalKind::terminate()).expect("SIGTERM handler");
    tokio::select! {_=signal::ctrl_c()=>{},_=term.recv()=>{}}
    if let Some(cache) = cache {
        cache.revoke();
    }
}

async fn rescan(host: Host, cfg: Config, share: Arc<Share>, cache: Option<Arc<cache::Cache>>) {
    let mut worker: Option<std::thread::JoinHandle<()>> = None;
    loop {
        // Local withdrawals never wait on network I/O. Admit completed files on the next scan.
        if let Some(cache) = &cache
            && worker.as_ref().is_none_or(|w| w.is_finished())
        {
            let books = host.books().await;
            worker = cache.refresh(&books, cfg.clamd.clone());
        }
        tokio::time::sleep(cfg.period).await;
        let dir = share.clone();
        let previous = host.books().await;
        let socket = cfg.clamd.clone();
        let replicas = cache.clone();
        let next = task::spawn_blocking(move || {
            let mut books = dir.scan(&previous, socket.as_deref())?;
            if let Some(cache) = replicas {
                cache.append(&mut books, &previous, socket.as_deref());
            }
            Ok::<_, io::Error>(books)
        })
        .await;
        let books = match next {
            Ok(Ok(books)) => books,
            _ => {
                eprintln!("Scan failed. Withdrawing catalog until the directory is available.");
                Books::new()
            }
        };
        host.replace(books).await;
    }
}

#[tokio::main]
async fn main() -> io::Result<()> {
    // HTTP and RTC dependencies enable different rustls providers.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let Some(mut cfg) = config::parse(env::args().skip(1))
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?
    else {
        return Ok(());
    };
    if !cfg.check {
        eprintln!(
            "Public read access for anyone who can reach this host. You are responsible for shared files, permissions and network exposure. File checks cannot rule out malware."
        );
    }
    let share = Share::open(&cfg.dir)?;
    let mut books = share.scan(&Books::new(), cfg.clamd.as_deref())?;
    let cache = cfg
        .cache
        .take()
        .map(|plan| plan.open(&cfg.dir))
        .transpose()?;
    if let Some(cache) = &cache {
        cache.append(&mut books, &Books::new(), cfg.clamd.as_deref());
    }
    println!("{} book(s) indexed", books.len());
    if cfg.check {
        return Ok(());
    }
    let listener = TcpListener::bind(cfg.addr).await?;

    let addr = listener.local_addr()?;
    if cfg.public_http {
        eprintln!(
            "Public HTTP enabled. Any website that can reach this endpoint can read the catalog and files."
        );
    }
    let publisher = cfg.public_origin.clone().map(discovery::Publisher::new);
    let host = Host::new(books, publisher.as_ref().map(|p| p.identity.clone()))
        .map_err(io::Error::other)?
        .with_upload_limit(cfg.upload_kib);
    if cfg.discovery {
        eprintln!(
            "Nostr discovery enabled. Relays and discovered hosts may see your IP. Use --no-discovery to disable."
        );
    }
    if let Some(p) = &publisher {
        eprintln!("Announcing {} on Nostr", p.identity.origin);
    }
    if cfg.p2p {
        eprintln!(
            "Public WebRTC sharing enabled. Any peer can search and download indexed files. Peers and STUN servers may see your IP."
        );
        signaling::start(host.clone(), &cfg.relays);
    }
    discovery::start(host.replicas.clone(), &cfg, publisher);
    let app = host.clone().http_router(addr, cfg.public_http);
    tokio::spawn(rescan(host, cfg, share, cache.clone()));
    println!("Listening on http://{addr}/");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown(cache))
        .await
}
