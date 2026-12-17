use crate::library::{Book, Books, Manifest};
use axum::{
    Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{Html, IntoResponse, Response},
    routing::get,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tokio::{
    sync::{RwLock, Semaphore},
    task,
};

const MAX_PIECE_READS: usize = 32;
const HTML: &str = include_str!("../../OpenRead.html");
const PAGE_SIZE: usize = 50;

struct Catalog {
    books: Arc<Books>,
    ordered: Vec<Arc<Book>>,
    revision: String,
}

impl Catalog {
    fn new(books: Books) -> Self {
        // IDs commit to all file bytes. Include the name so renames invalidate every page.
        let mut hash = Sha256::new();
        for book in books.values() {
            hash.update(book.manifest.id.as_bytes());
            hash.update(book.manifest.name.as_bytes());
            hash.update([0]);
        }
        Self {
            ordered: books.values().cloned().collect(),
            books: Arc::new(books),
            revision: format!("{:x}", hash.finalize()),
        }
    }
}

#[derive(Clone)]
pub struct Host {
    catalog: Arc<RwLock<Arc<Catalog>>>,
    slots: Arc<Semaphore>,
}

#[derive(Serialize)]
struct CatalogPage<'a> {
    version: u8,
    books: Vec<&'a Manifest>,
    wanted: &'static str,
    revision: &'a str,
    page: usize,
    pages: usize,
}

async fn catalog(
    State(host): State<Host>,
    number: Option<Path<usize>>,
    headers: HeaderMap,
) -> Response {
    let page = number.map_or(0, |Path(n)| n);
    let current = host.catalog.read().await.clone();
    let pages = current.ordered.len().div_ceil(PAGE_SIZE).max(1);
    if page >= pages {
        return StatusCode::NOT_FOUND.into_response();
    }
    let etag = format!("\"{}-{page}\"", current.revision);
    if headers
        .get(header::IF_NONE_MATCH)
        .is_some_and(|v| v == etag.as_str())
    {
        return (StatusCode::NOT_MODIFIED, [(header::ETAG, etag)]).into_response();
    }
    let books = current
        .ordered
        .iter()
        .skip(page * PAGE_SIZE)
        .take(PAGE_SIZE)
        .map(|book| &book.manifest)
        .collect();
    let body = CatalogPage {
        version: 1,
        books,
        wanted: "",
        revision: &current.revision,
        page,
        pages,
    };
    (
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::ETAG, &etag),
        ],
        serde_json::to_vec(&body).unwrap(),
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

impl Host {
    pub fn new(books: Books) -> Self {
        Self {
            catalog: Arc::new(RwLock::new(Arc::new(Catalog::new(books)))),
            slots: Arc::new(Semaphore::new(MAX_PIECE_READS)),
        }
    }

    pub async fn books(&self) -> Arc<Books> {
        self.catalog.read().await.books.clone()
    }

    pub async fn replace(&self, books: Books) {
        let updated = Arc::new(Catalog::new(books));
        let mut current = self.catalog.write().await;
        if updated.revision != current.revision {
            println!("{} book(s) indexed", updated.books.len());
        }
        *current = updated;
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
            .route("/openread/v1/catalog", get(catalog))
            .route("/openread/v1/catalog/{page}", get(catalog))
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
            .with_state(self)
    }
}
