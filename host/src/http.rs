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
const HTML: &str = include_str!("../../OpenRead.html");
const PAGE_SIZE: usize = 50;

// Older replicas verify only IDs and filenames. Keep that digest on the wire.
#[derive(Serialize, PartialEq)]
struct Revision {
    revision: String,
    #[serde(rename = "titleRevision", skip_serializing_if = "Option::is_none")]
    title_revision: Option<String>,
    #[serde(rename = "editionRevision", skip_serializing_if = "Option::is_none")]
    edition_revision: Option<String>,
}

impl Revision {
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

struct Catalog {
    books: Arc<Books>,
    ordered: Vec<Arc<Book>>,
    revision: Revision,
    index: Option<Arc<SearchIndex>>,
}

impl Catalog {
    fn summary_page(&self, page: usize) -> Option<Vec<u8>> {
        let pages = self.ordered.len().div_ceil(PAGE_SIZE).max(1);
        if page >= pages {
            return None;
        }
        let books = self
            .ordered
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
            revision: &self.revision,
            page,
            pages,
        })
        .ok()
    }

    fn new(books: Books, previous: Option<&Self>) -> rusqlite::Result<Self> {
        let revision = Revision::new(&books);
        let index = match previous {
            Some(old) if old.revision == revision && old.index.is_some() => old.index.clone(),
            _ => Some(Arc::new(SearchIndex::build(books.values().map(|b| {
                (
                    b.manifest.name.as_str(),
                    crate::edition::index_text(
                        b.manifest.title.as_deref(),
                        b.manifest.edition.as_deref(),
                    ),
                )
            }))?)),
        };
        Ok(Self {
            index,
            ordered: books.values().cloned().collect(),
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
    let current = host.catalog.read().await.clone();
    let pages = current.ordered.len().div_ceil(PAGE_SIZE).max(1);
    let chunks = futures_util::stream::iter((0..pages).map(move |page| {
        let mut line = current.summary_page(page).expect("in-range summary page");
        line.push(b'\n');
        Ok::<_, std::convert::Infallible>(line)
    }));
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
        let hits = current.hits(&query)?;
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
    fn hits(&self, query: &str) -> Result<Vec<Summary<'_>>, StatusCode> {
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
            .find(query, PAGE_SIZE)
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
    pub async fn local_search(&self, text: &str) -> Option<Vec<u8>> {
        let (current, query, permit) = self.prepare_search(text).await.ok()?;
        task::spawn_blocking(move || {
            let _permit = permit;
            serde_json::to_vec(&current.hits(&query).ok()?).ok()
        })
        .await
        .ok()?
    }
    pub async fn rtc_page(&self, page: usize) -> Option<Vec<u8>> {
        self.catalog.read().await.clone().summary_page(page)
    }

    pub async fn revision(&self) -> String {
        let catalog = self.catalog.read().await;
        let r = &catalog.revision;
        r.edition_revision
            .as_ref()
            .or(r.title_revision.as_ref())
            .unwrap_or(&r.revision)
            .clone()
    }
    pub async fn read_piece(&self, id: &str, index: usize) -> Result<Vec<u8>, StatusCode> {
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
        task::spawn_blocking(move || {
            let _permit = permit;
            book.piece(index)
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
            catalog: Arc::new(RwLock::new(Arc::new(Catalog::new(books, None)?))),
            slots: Arc::new(Semaphore::new(MAX_PIECE_READS)),
            searches: Arc::new(Semaphore::new(4)),
        })
    }

    pub async fn books(&self) -> Arc<Books> {
        self.catalog.read().await.books.clone()
    }

    pub async fn replace(&self, books: Books) {
        let previous = self.catalog.read().await.clone();
        let updated = task::spawn_blocking(move || Catalog::new(books, Some(&previous))).await;
        let updated = match updated {
            Ok(Ok(catalog)) => Arc::new(catalog),
            _ => {
                eprintln!("Catalog indexing failed. Withdrawing stale entries.");
                Arc::new(Catalog {
                    books: Arc::new(Books::new()),
                    ordered: Vec::new(),
                    revision: Revision::new(&Books::new()),
                    index: None,
                })
            }
        };
        let mut current = self.catalog.write().await;
        if updated.revision != current.revision {
            println!("{} book(s) indexed", updated.books.len());
        }
        *current = updated;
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
