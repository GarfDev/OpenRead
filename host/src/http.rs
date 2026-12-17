use crate::library::Books;
use axum::{
    Router,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{Html, IntoResponse, Response},
    routing::get,
};
use std::sync::Arc;
use tokio::{
    sync::{RwLock, Semaphore},
    task,
};

const MAX_PIECE_READS: usize = 32;
const HTML: &str = include_str!("../../OpenRead.html");
struct Catalog {
    books: Arc<Books>,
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
            books: Arc::new(books),
            body: body.into(),
            etag,
        }
    }
}
#[derive(Clone)]
pub struct Host {
    catalog: Arc<RwLock<Catalog>>,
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

impl Host {
    pub fn new(books: Books) -> Self {
        Self {
            catalog: Arc::new(RwLock::new(Catalog::new(books))),
            slots: Arc::new(Semaphore::new(MAX_PIECE_READS)),
        }
    }

    pub async fn books(&self) -> Arc<Books> {
        self.catalog.read().await.books.clone()
    }

    pub async fn replace(&self, books: Books) {
        let updated = Catalog::new(books);
        let mut current = self.catalog.write().await;
        if updated.etag != current.etag {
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
