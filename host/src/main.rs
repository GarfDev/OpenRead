mod clamd;
mod library;

use axum::{
    Router,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{Html, IntoResponse, Response},
    routing::get,
};
use library::{Books, scan};
use std::{env, io, net::SocketAddr, path::PathBuf, sync::Arc, time::Duration};
use tokio::{
    net::TcpListener,
    signal,
    sync::{RwLock, Semaphore},
    task,
};

const HTML: &str = include_str!("../../OpenRead.html");
const HELP: &str =
    "openread-host [--listen 127.0.0.1:7331] [--scan-seconds 30] [--clamd SOCKET] [--check] --share DIRECTORY

Share supported books directly inside DIRECTORY. All clients that can reach
this endpoint can download them. You are responsible for the files you serve,
redistribution rights and network access. File checks cannot rule out malware.
--clamd requires a clean scan via a local ClamAV Unix socket at each index pass.
--check indexes the directory and exits without opening a network socket.
For public access use a reverse proxy with HTTPS. Ctrl-C stops the host.";

struct Config {
    dir: PathBuf,
    addr: SocketAddr,
    period: Duration,
    check: bool,
    clamd: Option<PathBuf>,
}

fn config() -> Result<Option<Config>, String> {
    let mut args = env::args().skip(1);
    let mut dir = None;
    let mut addr = "127.0.0.1:7331".parse().unwrap();
    let mut seconds = 30u64;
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
            "--check" => check = true,
            _ => return Err(format!("Unknown or duplicate argument: {arg}")),
        }
    }
    if !(2..=86400).contains(&seconds) {
        return Err("Scan interval must be 2–86400 seconds".into());
    }
    let dir = dir.ok_or("Choose a dedicated directory with --share DIRECTORY")?;
    Ok(Some(Config {
        dir,
        addr,
        period: Duration::from_secs(seconds),
        check,
        clamd,
    }))
}

struct Catalog {
    books: Books,
    body: Bytes,
    etag: String,
}
impl Catalog {
    fn new(books: Books) -> Self {
        use sha2::{Digest, Sha256};
        let items: Vec<_> = books.values().map(|b| &b.manifest).collect();
        let body = serde_json::to_vec(&serde_json::json!({"version":1,"books":items,"wanted":""}))
            .unwrap();
        let etag = format!("\"{:x}\"", Sha256::digest(&body));
        Self {
            books,
            body: body.into(),
            etag,
        }
    }
}
#[derive(Clone)]
struct Host {
    catalog: Arc<RwLock<Arc<Catalog>>>,
    slots: Arc<Semaphore>,
}

async fn catalog(State(host): State<Host>, headers: HeaderMap) -> Response {
    let current = host.catalog.read().await;
    if headers
        .get(header::IF_NONE_MATCH)
        .is_some_and(|v| v == current.etag.as_str())
    {
        return StatusCode::NOT_MODIFIED.into_response();
    }
    (
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::ETAG, &current.etag),
        ],
        current.body.clone(),
    )
        .into_response()
}

async fn piece(
    State(host): State<Host>,
    Path((id, index)): Path<(String, usize)>,
) -> Result<impl IntoResponse, StatusCode> {
    let book = host
        .catalog
        .read()
        .await
        .books
        .get(&id)
        .cloned()
        .ok_or(StatusCode::NOT_FOUND)?;
    let permit = host
        .slots
        .try_acquire_owned()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let data = task::spawn_blocking(move || {
        let _permit = permit;
        book.piece(index)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
    .ok_or(StatusCode::NOT_FOUND)?;
    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], data))
}

async fn shutdown() {
    let mut term =
        signal::unix::signal(signal::unix::SignalKind::terminate()).expect("SIGTERM handler");
    tokio::select! {_=signal::ctrl_c()=>{},_=term.recv()=>{}}
}

#[tokio::main]
async fn main() -> io::Result<()> {
    let Some(cfg) = config().map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))? else {
        return Ok(());
    };
    if !cfg.check {
        eprintln!(
            "Public read access for anyone who can reach this host. You are responsible for shared files, permissions and network exposure. File checks cannot rule out malware."
        );
    }
    let books = scan(&cfg.dir, &Books::new(), cfg.clamd.as_deref())?;
    println!("{} book(s) indexed", books.len());
    if cfg.check {
        return Ok(());
    }
    let listener = TcpListener::bind(cfg.addr).await?;
    let host = Host {
        catalog: Arc::new(RwLock::new(Arc::new(Catalog::new(books)))),
        slots: Arc::new(Semaphore::new(32)),
    };
    let shared = host.catalog.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(cfg.period).await;
            let dir = cfg.dir.clone();
            let previous = shared.read().await.clone();
            let socket = cfg.clamd.clone();
            let next =
                task::spawn_blocking(move || scan(&dir, &previous.books, socket.as_deref())).await;
            let books = match next {
                Ok(Ok(books)) => books,
                _ => {
                    eprintln!("Scan failed. Withdrawing catalog until the directory is available.");
                    Books::new()
                }
            };
            let updated = Catalog::new(books);
            if updated.etag != shared.read().await.etag {
                println!("{} book(s) indexed", updated.books.len())
            }
            *shared.write().await = Arc::new(updated);
        }
    });
    let app = Router::new()
        .route("/", get(|| async { Html(HTML) }))
        .route(
            "/OpenRead.html",
            get(|| async {
                (
                    [
                        (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                        (
                            header::CONTENT_DISPOSITION,
                            "attachment; filename=\"OpenRead.html\"",
                        ),
                    ],
                    HTML,
                )
            }),
        )
        .route("/healthz", get(|| async { "ok\n" }))
        .route("/openread/v1/catalog", get(catalog))
        .route("/openread/v1/pieces/{id}/{index}", get(piece))
        .layer(axum::middleware::map_response(
            |mut response: Response| async move {
                let headers = response.headers_mut();
                headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*".parse().unwrap());
                headers.insert(header::CACHE_CONTROL, "no-cache".parse().unwrap());
                headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
                headers.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
                response
            },
        ))
        .with_state(host);
    println!("Listening on http://{}/", listener.local_addr()?);
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown())
        .await
}
