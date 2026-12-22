use crate::library::{Book, Books, Manifest};
use crate::search::SearchIndex;
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware::{Next, from_fn},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{net::SocketAddr, sync::Arc};
use tokio::{
    sync::{RwLock, Semaphore},
    task,
};

const MAX_PIECE_READS: usize = 32;
const MAX_STREAMS: usize = 4;
const HTML: &str = include_str!("../../../OpenRead.html");
const PAGE_SIZE: usize = 50;

// Share the read budget across HTTP and RTC until the last body reference drops.
struct HeldPiece {
    data: Vec<u8>,
    _permit: tokio::sync::OwnedSemaphorePermit,
}
impl AsRef<[u8]> for HeldPiece {
    fn as_ref(&self) -> &[u8] {
        &self.data
    }
}

// Older replicas verify only IDs and filenames. Keep that digest on the wire.
#[derive(Clone, Serialize, PartialEq)]
struct Revision {
    revision: String,
    #[serde(rename = "titleRevision", skip_serializing_if = "Option::is_none")]
    title_revision: Option<String>,
    #[serde(rename = "editionRevision", skip_serializing_if = "Option::is_none")]
    edition_revision: Option<String>,
}

impl Revision {
    fn effective(&self) -> &str {
        self.edition_revision
            .as_deref()
            .or(self.title_revision.as_deref())
            .unwrap_or(&self.revision)
    }

    fn new(books: &Books) -> Self {
        let mut hash = Sha256::new();
        let mut titled: Option<Sha256> = None;
        let mut detailed: Option<Sha256> = None;
        for book in books.values() {
            let m = &book.manifest;
            if m.edition.is_some() && detailed.is_none() {
                detailed = Some(titled.as_ref().unwrap_or(&hash).clone());
            }
            if let Some(h) = &mut detailed {
                crate::library::hash_listing(h, &m.id, &m.name, m.title.as_deref());
                if let Some(e) = &m.edition {
                    e.hash(h)
                }
            }
            if m.title.is_some() && titled.is_none() {
                titled = Some(hash.clone());
            }
            if let Some(h) = &mut titled {
                crate::library::hash_listing(h, &m.id, &m.name, m.title.as_deref());
            }
            crate::library::hash_listing(&mut hash, &m.id, &m.name, None);
        }
        Self {
            revision: format!("{:x}", hash.finalize()),
            edition_revision: detailed.map(|h| format!("{:x}", h.finalize())),
            title_revision: titled.map(|h| format!("{:x}", h.finalize())),
        }
    }
}

const ROUTING_BYTES: usize = 1024;

// Hash UTF-8 bytes, but slide by Unicode code point, exactly as the browser does.
fn add_trigrams(bits: &mut [u8; ROUTING_BYTES], text: &str, remaining: &mut usize) {
    for ((start, _), (end, ch)) in text.char_indices().zip(text.char_indices().skip(2)) {
        let hash = text[start..end + ch.len_utf8()]
            .bytes()
            .fold(2166136261_u32, |h, byte| {
                (h ^ u32::from(byte)).wrapping_mul(16777619)
            });
        let bit = hash as usize & (ROUTING_BYTES * 8 - 1);
        let byte = &mut bits[bit / 8];
        let mask = 1 << (bit % 8);
        if *byte & mask == 0 {
            *byte |= mask;
            *remaining -= 1;
            if *remaining == 0 {
                return;
            }
        }
    }
}

struct Catalog {
    books: Arc<Books>,
    ordered: Arc<Vec<Arc<Book>>>,
    revision: Revision,
    index: Option<Arc<SearchIndex>>,
    routing: [u8; ROUTING_BYTES],
}

impl Catalog {
    fn summary_page(ordered: &[Arc<Book>], revision: &Revision, page: usize) -> Option<Vec<u8>> {
        let pages = ordered.len().div_ceil(PAGE_SIZE).max(1);
        if page >= pages {
            return None;
        }
        let books = ordered
            .iter()
            .skip(page * PAGE_SIZE)
            .take(PAGE_SIZE)
            .map(|book| Summary::from(&book.manifest))
            .collect();
        serde_json::to_vec(&CatalogPage {
            stream: None,
            version: 2,
            books,
            wanted: None,
            index_revision: None,
            identity: None,
            revision,
            page,
            pages,
        })
        .ok()
    }

    fn new(
        books: Books,
        previous: Option<&Self>,
        under_pressure: impl FnMut() -> bool,
    ) -> rusqlite::Result<Self> {
        let revision = Revision::new(&books);
        let (index, routing) = match previous {
            Some(old) if old.revision == revision && old.index.is_some() => {
                (old.index.clone(), old.routing)
            }
            _ => {
                let index = SearchIndex::build_checked(
                    books.values().map(|b| {
                        let m = &b.manifest;
                        (
                            m.name.as_str(),
                            crate::edition::index_text(m.title.as_deref(), m.edition.as_deref()),
                            m.edition.as_ref().map(|e| e.search_extra()),
                        )
                    }),
                    under_pressure,
                )?;
                if index.is_none() {
                    eprintln!("Resource pressure. Deferring text search until a later scan.");
                }
                // Clients cache this by revision even if the SQLite build was interrupted.
                let mut routing = [0; ROUTING_BYTES];
                let mut remaining = ROUTING_BYTES * 8;
                for book in books.values() {
                    if remaining == 0 {
                        break;
                    }
                    let m = &book.manifest;
                    add_trigrams(&mut routing, &m.name.to_lowercase(), &mut remaining);
                    if let Some(text) =
                        crate::edition::index_text(m.title.as_deref(), m.edition.as_deref())
                    {
                        for field in text.lines() {
                            add_trigrams(&mut routing, field, &mut remaining);
                        }
                    }
                }
                (index.map(Arc::new), routing)
            }
        };
        Ok(Self {
            index,
            routing,
            ordered: Arc::new(books.values().cloned().collect()),
            books: Arc::new(books),
            revision,
        })
    }
}

#[derive(Clone)]
pub struct Host {
    pub replicas: crate::replicas::Replicas,
    catalog: Arc<RwLock<Arc<Catalog>>>,
    slots: Arc<Semaphore>,
    upload: Option<Arc<tokio::sync::Mutex<crate::upload::Upload>>>,
    streams: Arc<Semaphore>,
    searches: Arc<Semaphore>,
}

#[derive(Serialize)]
struct CatalogPage<'a, T> {
    #[serde(skip_serializing_if = "Option::is_none")]
    stream: Option<bool>,
    version: u8,
    books: Vec<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    wanted: Option<&'static str>,
    #[serde(flatten)]
    revision: &'a Revision,
    #[serde(rename = "indexRevision", skip_serializing_if = "Option::is_none")]
    index_revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    identity: Option<&'a crate::discovery::Identity>,
    page: usize,
    pages: usize,
}

async fn catalog(
    State(host): State<Host>,
    number: Option<Path<usize>>,
    headers: HeaderMap,
) -> Response {
    catalog_page(&host, number, headers, false).await
}

async fn catalog_page(
    host: &Host,
    number: Option<Path<usize>>,
    headers: HeaderMap,
    compact: bool,
) -> Response {
    let page = number.map_or(0, |Path(n)| n);
    let current = host.catalog.read().await.clone();
    let pages = current.ordered.len().div_ceil(PAGE_SIZE).max(1);
    if page >= pages {
        return StatusCode::NOT_FOUND.into_response();
    }
    let index_revision = compact.then(|| host.replicas.revision());
    let etag = format!(
        "\"{}-{page}-{compact}-{}\"",
        current
            .revision
            .edition_revision
            .as_ref()
            .or(current.revision.title_revision.as_ref())
            .unwrap_or(&current.revision.revision),
        index_revision.as_deref().unwrap_or_default()
    );
    if headers
        .get(header::IF_NONE_MATCH)
        .is_some_and(|v| v == etag.as_str())
    {
        return (StatusCode::NOT_MODIFIED, [(header::ETAG, etag)]).into_response();
    }
    let books: Vec<_> = current
        .ordered
        .iter()
        .skip(page * PAGE_SIZE)
        .take(PAGE_SIZE)
        .map(|book| &book.manifest)
        .collect();
    let response = if compact {
        json(&CatalogPage {
            stream: Some(true),
            version: 2,
            books: books.into_iter().map(Summary::from).collect(),
            wanted: None,
            index_revision,
            identity: host.replicas.identity.as_ref(),
            revision: &current.revision,
            page,
            pages,
        })
    } else {
        json(&CatalogPage {
            stream: None,
            version: 1,
            books,
            wanted: Some(""),
            index_revision: None,
            identity: None,
            revision: &current.revision,
            page,
            pages,
        })
    };
    ([(header::ETAG, etag)], response).into_response()
}

#[derive(Serialize)]
struct SearchResults<'a> {
    neighbors: Vec<serde_json::Value>,
    #[serde(rename = "moreNeighbors")]
    more_neighbors: bool,
    version: u8,
    books: Vec<Summary<'a>>,
    #[serde(flatten)]
    revision: &'a Revision,
}

#[derive(Serialize)]
struct Summary<'a> {
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    edition: Option<&'a crate::edition::Edition>,
    id: &'a str,
    size: u64,
}

impl<'a> From<&'a Manifest> for Summary<'a> {
    fn from(m: &'a Manifest) -> Self {
        Self {
            name: &m.name,
            title: m.title.as_deref(),
            edition: m.edition.as_deref(),
            id: &m.id,
            size: m.size,
        }
    }
}

fn json(value: &impl Serialize) -> Response {
    (
        [(header::CONTENT_TYPE, "application/json")],
        serde_json::to_vec(value).unwrap(),
    )
        .into_response()
}

async fn manifest(
    State(host): State<Host>,
    Path(id): Path<String>,
) -> Result<Response, StatusCode> {
    let book = host
        .catalog
        .read()
        .await
        .books
        .get(&id)
        .cloned()
        .ok_or(StatusCode::NOT_FOUND)?;
    Ok(json(&book.manifest))
}

// One immutable revision per request. Only encode the next page as the client reads.
async fn catalog_stream(State(host): State<Host>) -> Response {
    let Ok(permit) = host.streams.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    // A slow reader needs only the listing, not a retired SQLite index.
    let (ordered, revision) = {
        let current = host.catalog.read().await;
        (current.ordered.clone(), current.revision.clone())
    };
    let pages = ordered.len().div_ceil(PAGE_SIZE).max(1);
    let chunks = futures_util::stream::unfold(
        (0, ordered, revision, permit),
        move |(page, ordered, revision, permit)| async move {
            if page == pages {
                return None;
            }
            if page > 0 {
                task::yield_now().await;
            }
            let mut line =
                Catalog::summary_page(&ordered, &revision, page).expect("in-range summary page");
            line.push(b'\n');
            Some((
                Ok::<_, std::convert::Infallible>(line),
                (page + 1, ordered, revision, permit),
            ))
        },
    );
    (
        [
            (header::CONTENT_TYPE, "application/x-ndjson"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        axum::body::Body::from_stream(chunks),
    )
        .into_response()
}

async fn summaries(
    State(host): State<Host>,
    number: Option<Path<usize>>,
    headers: HeaderMap,
) -> Response {
    catalog_page(&host, number, headers, true).await
}

async fn search(
    State(host): State<Host>,
    number: Option<Path<usize>>,
    text: String,
) -> Result<Response, StatusCode> {
    let (current, query, permit) = host.prepare_search(&text).await?;
    task::spawn_blocking(move || {
        let _permit = permit;
        let hits = current.hits(&query, false)?;
        let (neighbors, more_neighbors) =
            host.replicas.hints(&query, number.map_or(0, |Path(n)| n));
        let mut response = json(&SearchResults {
            version: 2,
            books: hits,
            neighbors,
            more_neighbors,
            revision: &current.revision,
        });
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
        Ok(response)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}

async fn piece(
    State(host): State<Host>,
    Path((id, index)): Path<(String, usize)>,
) -> Result<impl IntoResponse, StatusCode> {
    let data = host.read_piece(&id, index).await?;
    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], data))
}

impl Catalog {
    fn hits(&self, query: &str, text_search: bool) -> Result<Vec<Summary<'_>>, StatusCode> {
        if query.len() == 64 && query.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Ok(self
                .books
                .get(query)
                .into_iter()
                .map(|book| Summary::from(&book.manifest))
                .collect());
        }
        Ok(self
            .index
            .as_ref()
            .ok_or(StatusCode::SERVICE_UNAVAILABLE)?
            .find(query, PAGE_SIZE, text_search)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
            .into_iter()
            .map(|i| Summary::from(&self.ordered[i].manifest))
            .collect())
    }
}
// Trust only the bound address, never DNS or proxy-supplied forwarding headers.
fn same_origin(headers: &HeaderMap, listen: SocketAddr) -> bool {
    let mut hosts = headers.get_all(header::HOST).iter();
    let Some(host) = hosts.next().and_then(|h| h.to_str().ok()) else {
        return false;
    };
    if hosts.next().is_some() || host.contains('%') {
        return false;
    }
    let port = format!(":{}", listen.port());
    let name = match host.strip_suffix(&port) {
        Some(name) => name,
        None if listen.port() == 80 => host,
        None => return false,
    };
    if name.eq_ignore_ascii_case("localhost") {
        if !listen.ip().is_loopback() && !listen.ip().is_unspecified() {
            return false;
        }
    } else {
        let Ok(addr) = format!("{name}{port}").parse::<SocketAddr>() else {
            return false;
        };
        if addr.ip() != listen.ip()
            && !(listen.ip().is_unspecified() && listen.is_ipv4() == addr.is_ipv4())
        {
            return false;
        }
    }
    let mut origins = headers.get_all(header::ORIGIN).iter();
    let Some(origin) = origins.next() else {
        return true;
    };
    if origins.next().is_some() {
        return false;
    }
    let Ok(origin) = origin.to_str() else {
        return false;
    };
    origin.eq_ignore_ascii_case(&format!("http://{name}{port}"))
        || (listen.port() == 80 && origin.eq_ignore_ascii_case(&format!("http://{name}")))
}

impl Host {
    async fn prepare_search(
        &self,
        text: &str,
    ) -> Result<(Arc<Catalog>, String, tokio::sync::OwnedSemaphorePermit), StatusCode> {
        let query = text.trim().to_lowercase();
        if !(3..=192).contains(&query.chars().count()) || query.chars().any(char::is_control) {
            return Err(StatusCode::BAD_REQUEST);
        }
        let permit = self
            .searches
            .clone()
            .try_acquire_owned()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        Ok((self.catalog.read().await.clone(), query, permit))
    }
    pub async fn local_search(&self, text: &str, text_search: bool) -> Option<Vec<u8>> {
        // Split search2 on whitespace without admitting control characters to MATCH.
        let spaces = text_search.then(|| text.replace(['\t', '\n', '\r', '\x0b', '\x0c'], " "));
        let (current, query, permit) = self
            .prepare_search(spaces.as_deref().unwrap_or(text))
            .await
            .ok()?;
        task::spawn_blocking(move || {
            let _permit = permit;
            serde_json::to_vec(&current.hits(&query, text_search).ok()?).ok()
        })
        .await
        .ok()?
    }
    pub async fn rtc_page(&self, page: usize) -> Option<Vec<u8>> {
        let current = self.catalog.read().await.clone();
        Catalog::summary_page(&current.ordered, &current.revision, page)
    }

    pub async fn revision(&self) -> String {
        self.catalog.read().await.revision.effective().to_owned()
    }

    pub async fn routing(&self, compact: bool) -> Vec<u8> {
        // A rescan must never pair a new revision with the previous bitmap.
        let catalog = self.catalog.read().await;
        // Only routing2 permits a one-byte all-ones marker. Legacy routing is always full.
        let mask: &[u8] = if compact && catalog.routing == [0xff; ROUTING_BYTES] {
            &[0xff]
        } else {
            &catalog.routing
        };
        let mut response = Vec::with_capacity(64 + mask.len());
        response.extend_from_slice(catalog.revision.effective().as_bytes());
        response.extend_from_slice(mask);
        response
    }

    pub fn with_upload_limit(mut self, kib: Option<u32>) -> Self {
        self.upload = kib.map(|n| Arc::new(tokio::sync::Mutex::new(crate::upload::Upload::new(n))));
        self
    }

    pub async fn read_piece(&self, id: &str, index: usize) -> Result<bytes::Bytes, StatusCode> {
        let book = self
            .catalog
            .read()
            .await
            .books
            .get(id)
            .cloned()
            .ok_or(StatusCode::NOT_FOUND)?;
        let permit = self
            .slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        if let Some(upload) = &self.upload {
            // All waiters hold one of the existing 32 slots. Only the head
            // sleeps. Never hold the catalog lock while pacing a piece.
            let offset = index
                .checked_mul(crate::library::CHUNK)
                .ok_or(StatusCode::NOT_FOUND)?;
            let bytes = (book.manifest.size as usize)
                .checked_sub(offset)
                .filter(|n| *n > 0)
                .ok_or(StatusCode::NOT_FOUND)?
                .min(crate::library::CHUNK);
            tokio::time::timeout(std::time::Duration::from_secs(7), async {
                upload.lock().await.admit(bytes).await;
            })
            .await
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
            if !self
                .catalog
                .read()
                .await
                .books
                .get(id)
                .is_some_and(|current| Arc::ptr_eq(current, &book))
            {
                return Err(StatusCode::NOT_FOUND);
            }
        }
        task::spawn_blocking(move || {
            book.piece(index).map(|data| {
                bytes::Bytes::from_owner(HeldPiece {
                    data,
                    _permit: permit,
                })
            })
        })
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .ok_or(StatusCode::NOT_FOUND)
    }

    pub fn new(
        books: Books,
        identity: Option<crate::discovery::Identity>,
    ) -> rusqlite::Result<Self> {
        Ok(Self {
            replicas: crate::replicas::Replicas::new(identity),
            catalog: Arc::new(RwLock::new(Arc::new(Catalog::new(
                books,
                None,
                crate::signaling::under_pressure,
            )?))),
            slots: Arc::new(Semaphore::new(MAX_PIECE_READS)),
            upload: None,
            searches: Arc::new(Semaphore::new(4)),
            streams: Arc::new(Semaphore::new(MAX_STREAMS)),
        })
    }

    pub async fn books(&self) -> Arc<Books> {
        self.catalog.read().await.books.clone()
    }

    pub async fn replace(&self, books: Books) {
        self.replace_checked(books, crate::signaling::under_pressure)
            .await
    }

    async fn replace_checked(
        &self,
        books: Books,
        under_pressure: impl FnMut() -> bool + Send + 'static,
    ) {
        let previous = self.catalog.read().await.clone();
        let updated =
            task::spawn_blocking(move || Catalog::new(books, Some(&previous), under_pressure))
                .await;
        let updated = match updated {
            Ok(Ok(catalog)) => Arc::new(catalog),
            _ => {
                eprintln!("Catalog indexing failed. Withdrawing stale entries.");
                Arc::new(Catalog {
                    books: Arc::new(Books::new()),
                    ordered: Arc::default(),
                    revision: Revision::new(&Books::new()),
                    index: None,
                    routing: [0; ROUTING_BYTES],
                })
            }
        };
        let mut current = self.catalog.write().await;
        if updated.revision != current.revision {
            println!("{} book(s) indexed", updated.books.len());
        }
        let retired = std::mem::replace(&mut *current, updated);
        drop(current);
        // Releasing a large SQLite database must not block piece readers.
        let _ = task::spawn_blocking(move || drop(retired)).await;
    }

    pub fn http_router(self, listen: SocketAddr, public: bool) -> Router {
        self.router()
            .layer(from_fn(move |req: Request, next: Next| async move {
                if !public && !same_origin(req.headers(), listen) {
                    return StatusCode::FORBIDDEN.into_response();
                }
                let mut response = next.run(req).await;
                if public {
                    response
                        .headers_mut()
                        .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*".parse().unwrap());
                }
                response
            }))
    }

    pub fn router(self) -> Router {
        Router::new()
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
            .route("/openread/v2/catalog", get(summaries))
            .route("/openread/v2/catalog-stream", get(catalog_stream))
            .route("/openread/v2/catalog/{page}", get(summaries))
            .route("/openread/v2/manifest/{id}", get(manifest))
            .route(
                "/openread/v2/search",
                post(search).layer(DefaultBodyLimit::max(1024)),
            )
            .route(
                "/openread/v2/search/{page}",
                post(search).layer(DefaultBodyLimit::max(1024)),
            )
            .route("/openread/v1/catalog", get(catalog))
            .route("/openread/v1/catalog/{page}", get(catalog))
            .route("/openread/v1/pieces/{id}/{index}", get(piece))
            .layer(axum::middleware::map_response(
                |mut response: Response| async move {
                    let headers = response.headers_mut();
                    headers
                        .entry(header::CACHE_CONTROL)
                        .or_insert("no-cache".parse().unwrap());
                    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
                    headers.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
                    response
                },
            ))
            .with_state(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn pacing_does_not_block_withdrawal_or_keep_a_retired_piece_alive() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("read.txt"), "Voluntary upload").unwrap();
        let books = crate::library::scan(dir.path(), &Books::new(), None).unwrap();
        let id = books.keys().next().unwrap().clone();
        let host = Host::new(books, None).unwrap().with_upload_limit(Some(256));
        let reader = host.clone();
        let gate = host.upload.as_ref().unwrap().lock().await;
        let mut pending = Box::pin(reader.read_piece(&id, 0));
        assert!(futures_util::poll!(&mut pending).is_pending());
        assert_eq!(host.slots.available_permits(), MAX_PIECE_READS - 1);
        host.replace(Books::new()).await;
        drop(gate);
        assert_eq!(pending.await, Err(StatusCode::NOT_FOUND));
        assert_eq!(host.slots.available_permits(), MAX_PIECE_READS);
    }

    #[tokio::test]
    async fn catalog_yields_between_pages_and_releases_the_last_stream() {
        use futures_util::StreamExt;
        let dir = tempfile::tempdir().unwrap();
        for i in 0..=PAGE_SIZE {
            std::fs::write(
                dir.path().join(format!("title-{i}.txt")),
                format!("Entry {i}"),
            )
            .unwrap();
        }
        let books = crate::library::scan(dir.path(), &Books::new(), None).unwrap();
        let host = Host::new(books, None).unwrap();
        let mut chunks = catalog_stream(State(host.clone()))
            .await
            .into_body()
            .into_data_stream();
        assert!(chunks.next().await.unwrap().is_ok());
        assert!(futures_util::poll!(chunks.next()).is_pending());
        assert!(chunks.next().await.unwrap().is_ok());
        assert!(chunks.next().await.is_none());
        assert_eq!(host.streams.available_permits(), MAX_STREAMS);
    }

    #[tokio::test]
    async fn slow_consumers_share_bounded_slots_and_recover_on_drop() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("held.txt"), vec![b'a'; 262144]).unwrap();
        let books = crate::library::scan(dir.path(), &Books::new(), None).unwrap();
        let id = books.keys().next().unwrap().clone();
        let host = Host::new(books, None).unwrap();
        assert_eq!(host.slots.available_permits(), MAX_PIECE_READS);
        let mut held =
            futures_util::future::join_all((0..MAX_PIECE_READS).map(|_| host.read_piece(&id, 0)))
                .await;
        assert_eq!(
            held.iter()
                .map(|p| p.as_ref().unwrap().len())
                .sum::<usize>(),
            8 * 1024 * 1024
        );
        let last = held[0].as_ref().unwrap().clone();
        held.remove(0).unwrap();
        assert_eq!(
            host.clone().read_piece(&id, 0).await,
            Err(StatusCode::SERVICE_UNAVAILABLE)
        );
        drop(last);
        assert_eq!(host.read_piece(&id, 1).await, Err(StatusCode::NOT_FOUND));
        assert_eq!(host.read_piece(&id, 0).await.unwrap().len(), 262144);
        drop(held);
        assert_eq!(host.slots.available_permits(), MAX_PIECE_READS);
        let streams = futures_util::future::join_all(
            (0..MAX_STREAMS).map(|_| catalog_stream(State(host.clone()))),
        )
        .await;
        assert!(streams.iter().all(|s| s.status() == StatusCode::OK));
        assert_eq!(
            catalog_stream(State(host.clone())).await.status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
        drop(streams);
        assert_eq!(host.streams.available_permits(), MAX_STREAMS);
        let stream = catalog_stream(State(host.clone())).await;
        let line = axum::body::to_bytes(stream.into_body(), 65536)
            .await
            .unwrap();
        assert_eq!(line.last(), Some(&b'\n'));
        assert_eq!(host.streams.available_permits(), MAX_STREAMS);
    }

    #[tokio::test]
    async fn search2_matches_across_fields_and_keeps_legacy_and_digest_lookup_exact() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("scan_033.txt"), "Hello").unwrap();
        std::fs::write(
            dir.path().join("openread.json"),
            r#"{"scan_033.txt":{
            "title":"Đất nước đứng lên","author":"Nguyễn Ngọc","originalTitle":"Cánh Đồng",
            "publisher":"Văn Học","language":"vi","year":2025,"isbn":"0-306-40615-2"}}"#,
        )
        .unwrap();
        let books = crate::library::scan(dir.path(), &Books::new(), None).unwrap();
        let id = books.keys().next().unwrap().clone();
        let host = Host::new(books, None).unwrap();
        let expected = host.local_search(&id, false).await.unwrap();
        let rows: serde_json::Value = serde_json::from_slice(&expected).unwrap();
        assert_eq!(rows[0]["title"], "Đất nước đứng lên");
        assert_eq!(rows[0]["edition"]["author"], "Nguyễn Ngọc");
        for query in [
            "ĐẤT NU\u{31b}Ơ\u{301}C",
            " Nuoc  dat ",
            "Nguyễn 2025",
            "van hoc dung ngoc",
            "0-306-40615-2",
            "9780306406157",
            "scan_033.txt",
            "hoc vi",
            "ngoc\tvi\n2025",
            "dat\u{feff}nuoc",
            "vi le",
            "ong dat 033",
            "NGỌC ngoc ngọc",
            "nh\u{a0}vi",
            "a o",
            &id,
        ] {
            assert_eq!(
                host.local_search(query, true).await.unwrap(),
                expected,
                "{query}"
            );
        }
        for query in [
            "nung!",
            "Nguyen 2024",
            "Ngoc *",
            "hoc OR vi",
            &"a".repeat(64),
        ] {
            assert_eq!(
                host.local_search(query, true).await.unwrap(),
                b"[]",
                "{query}"
            );
        }
        assert_eq!(host.local_search("nguyễn", false).await.unwrap(), expected);
        for query in ["dat", "hoc vi", "văn học", "2025", "0-306-40615-2"] {
            assert_eq!(host.local_search(query, false).await.unwrap(), b"[]");
        }
        assert!(host.local_search("ngoc\tvi", false).await.is_none());
        for query in ["ab", "a\0b", "a\x01b", &"x".repeat(193)] {
            assert!(host.local_search(query, true).await.is_none());
        }
    }

    #[tokio::test]
    async fn pressure_keeps_unchanged_search_and_withdraws_before_retrying() {
        let dir = tempfile::tempdir().unwrap();
        let scan = || crate::library::scan(dir.path(), &Books::new(), None).unwrap();
        let removed = dir.path().join("withdrawn.txt");
        std::fs::write(&removed, "Old").unwrap();
        let first = scan();
        let withdrawn = first.keys().next().unwrap().clone();
        std::fs::write(dir.path().join("survivor.txt"), "Keep").unwrap();
        let host = Host::new(scan(), None).unwrap();
        let old = Arc::downgrade(host.catalog.read().await.index.as_ref().unwrap());
        let stream = catalog_stream(State(host.clone())).await;
        host.replace_checked(scan(), || panic!("unchanged revision"))
            .await;
        assert!(Arc::ptr_eq(
            &old.upgrade().unwrap(),
            host.catalog.read().await.index.as_ref().unwrap()
        ));
        let expected = host.local_search("survivor", true).await.unwrap();
        let previous = host.revision().await;

        std::fs::remove_file(removed).unwrap();
        let survivor = scan().keys().next().unwrap().clone();
        host.replace_checked(scan(), || true).await;
        assert!(old.upgrade().is_none(), "slow stream retained old index");
        drop(stream);
        let revision = host.revision().await;
        assert_ne!(previous, revision);
        let mask = host.routing(false).await;
        assert_eq!(&mask[..64], revision.as_bytes());
        assert_eq!(
            host.read_piece(&withdrawn, 0).await,
            Err(StatusCode::NOT_FOUND)
        );
        assert_eq!(
            host.read_piece(&survivor, 0).await.unwrap().as_ref(),
            b"Keep"
        );
        assert!(host.rtc_page(0).await.is_some());
        for mode in [false, true] {
            assert_eq!(host.local_search(&survivor, mode).await.unwrap(), expected);
            assert_eq!(host.local_search(&withdrawn, mode).await.unwrap(), b"[]");
            assert!(host.local_search("survivor", mode).await.is_none());
        }
        assert_eq!(
            search(State(host.clone()), None, "survivor".into())
                .await
                .unwrap_err(),
            StatusCode::SERVICE_UNAVAILABLE
        );

        host.replace_checked(scan(), || false).await;
        assert_eq!(host.routing(false).await, mask);
        for mode in [false, true] {
            assert_eq!(host.local_search("survivor", mode).await.unwrap(), expected);
            assert_eq!(host.local_search("withdrawn", mode).await.unwrap(), b"[]");
        }
    }

    #[tokio::test]
    async fn routing_matches_browser_utf8_trigrams_and_tracks_the_ping_revision() {
        let dir = tempfile::tempdir().unwrap();
        let scan = || crate::library::scan(dir.path(), &Books::new(), None).unwrap();
        let host = Host::new(scan(), None).unwrap();
        let empty = host.routing(false).await;
        assert_eq!(empty.len(), 1088);
        assert_eq!(&empty[..64], host.revision().await.as_bytes());
        assert_eq!(&empty[64..], &[0; 1024]);

        std::fs::write(dir.path().join("ABC.TXT"), "Hello").unwrap();
        let metadata = dir.path().join("openread.json");
        std::fs::write(&metadata, r#"{"ABC.TXT":{"title":"ĐẢO","author":"A🍂B","originalTitle":"É😀B","isbn":"0-306-40615-2"}}"#).unwrap();
        host.replace(scan()).await;
        let answer = host.routing(false).await;
        assert_ne!(&answer[..64], &empty[..64]);
        assert_eq!(&answer[..64], host.revision().await.as_bytes());
        // Array.from(lowercase), TextEncoder and Math.imul, including canonical ISBN-13.
        let mut expected = [0_u8; 1024];
        for bit in [
            2315, 1364, 2496, 6245, 2543, 7487, 7872, 2794, 5779, 1806, 7826, 6444, 1984, 4157,
            6165, 4685, 2142, 5927, 1780,
        ] {
            expected[bit / 8] |= 1 << (bit % 8);
        }
        assert_eq!(&answer[64..], &expected);
        host.replace(scan()).await;
        assert_eq!(answer, host.routing(false).await);
        std::fs::write(metadata, r#"{"ABC.TXT":"ĐẢO"}"#).unwrap();
        host.replace(scan()).await;
        let changed = host.routing(false).await;
        assert_eq!(&changed[..64], host.revision().await.as_bytes());
        assert_ne!(&answer[..64], &changed[..64]);
        assert_eq!(changed[64 + 7872 / 8] & 1, 0);
    }

    #[tokio::test]
    async fn compact_marker_requires_every_bit_and_never_changes_legacy_routing() {
        let host = Host::new(Books::new(), None).unwrap();
        assert_eq!(host.routing(true).await, host.routing(false).await);
        let revision = host.revision().await;
        {
            let mut snapshot = host.catalog.write().await;
            Arc::get_mut(&mut snapshot).unwrap().routing.fill(0xff);
        }
        let full = host.routing(false).await;
        assert_eq!(&full[..64], revision.as_bytes());
        assert_eq!(&full[64..], &[0xff; ROUTING_BYTES]);
        let compact = host.routing(true).await;
        assert_eq!(&compact[..64], revision.as_bytes());
        assert_eq!(&compact[64..], &[0xff]);
        {
            let mut snapshot = host.catalog.write().await;
            Arc::get_mut(&mut snapshot).unwrap().routing[ROUTING_BYTES - 1] = 0xfe;
        }
        let almost = host.routing(true).await;
        assert_eq!(almost.len(), 1088);
        assert_eq!(almost, host.routing(false).await);
        assert_eq!(almost.last(), Some(&0xfe));
    }

    #[test]
    fn saturation_keeps_every_bit_and_duplicates_do_not_count_twice() {
        let mut bits = [0; ROUTING_BYTES];
        let mut remaining = ROUTING_BYTES * 8;
        add_trigrams(&mut bits, "aaaaa", &mut remaining);
        assert_eq!(remaining, 8191);
        'fill: for a in 32..127 {
            for b in 32..127 {
                for c in 32..127 {
                    add_trigrams(
                        &mut bits,
                        std::str::from_utf8(&[a, b, c]).unwrap(),
                        &mut remaining,
                    );
                    if remaining == 0 {
                        break 'fill;
                    }
                }
            }
        }
        assert_eq!(bits, [255; ROUTING_BYTES]);
        add_trigrams(&mut bits, "a🍂b", &mut remaining);
        assert_eq!(remaining, 0);
    }

    fn allowed(addr: &str, host: &str, origin: Option<&str>) -> bool {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, host.parse().unwrap());
        if let Some(value) = origin {
            headers.insert(header::ORIGIN, value.parse().unwrap());
        }
        same_origin(&headers, addr.parse().unwrap())
    }

    #[test]
    fn accepts_the_bound_ip_and_localhost_only_on_the_right_port() {
        for (addr, host) in [
            ("127.0.0.1:7331", "127.0.0.1:7331"),
            ("127.0.0.1:43210", "localhost:43210"),
            ("[::1]:7331", "[::1]:7331"),
            ("192.0.2.1:80", "192.0.2.1"),
            ("0.0.0.0:7331", "192.0.2.1:7331"),
            ("[::]:7331", "[2001:db8::1]:7331"),
        ] {
            assert!(allowed(addr, host, None));
            assert!(allowed(addr, host, Some(&format!("http://{host}"))));
        }
        assert!(allowed(
            "127.0.0.1:80",
            "localhost:80",
            Some("http://localhost")
        ));
        assert!(!allowed("192.0.2.1:80", "localhost", None));
        assert!(!allowed("0.0.0.0:7331", "example.org:7331", None));
    }

    #[test]
    fn rejects_rebinding_cross_origin_and_ambiguous_headers() {
        let addr = "127.0.0.1:7331";
        for host in [
            "example.org:7331",
            "127.0.0.1",
            "localhost:80",
            "localhost.:7331",
            "localhost.example:7331",
            "user@127.0.0.1:7331",
            "127.0.0.2:7331",
            "127.1:7331",
            "[::1]:7331",
        ] {
            assert!(!allowed(addr, host, None), "{host}");
        }
        for origin in [
            "null",
            "http://example.org:7331",
            "https://127.0.0.1:7331",
            "http://localhost:7331",
            "http://127.0.0.1:7331/",
            "http://127.0.0.1:80",
        ] {
            assert!(!allowed(addr, addr, Some(origin)), "{origin}");
        }
        let mut headers = HeaderMap::new();
        let listen = addr.parse().unwrap();
        headers.insert("x-forwarded-host", addr.parse().unwrap());
        assert!(!same_origin(&headers, listen));
        headers.append(header::HOST, addr.parse().unwrap());
        headers.append(header::HOST, addr.parse().unwrap());
        assert!(!same_origin(&headers, listen));
        headers.insert(header::HOST, addr.parse().unwrap());
        for _ in 0..2 {
            headers.append(header::ORIGIN, "http://127.0.0.1:7331".parse().unwrap());
        }
        assert!(!same_origin(&headers, listen));
    }
}
