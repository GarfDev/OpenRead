// Index one immutable catalog at a time. Only complete revisions become searchable.
// Temporary databases close between reads, so idle peers cost no file descriptors.
use crate::discovery::Identity;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    sync::{Arc, RwLock},
    time::Duration,
};
use tempfile::TempPath;
use tokio::{
    sync::{OwnedSemaphorePermit, Semaphore},
    task,
};

// Charge staged and searchable databases to the same 512 MiB allowance.
const PAGE_BYTES: usize = 4096;
const INDEX_PAGES: usize = 512 * 1024 * 1024 / PAGE_BYTES;
use ureq::{Agent, http::Uri};

type Shards = BTreeMap<String, Arc<Shard>>;
#[derive(Clone)]
pub struct Replicas {
    shards: Arc<RwLock<Shards>>,
    slots: Arc<Semaphore>,
    space: Arc<Semaphore>,
    pub identity: Option<Identity>,
}

#[derive(Deserialize, Serialize)]
struct Listing {
    id: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    edition: Option<Box<crate::edition::Edition>>,
    size: i64,
}

#[derive(Deserialize)]
struct Page {
    version: u8,
    page: usize,
    pages: usize,
    revision: String,
    #[serde(rename = "titleRevision")]
    title_revision: Option<String>,
    #[serde(rename = "editionRevision")]
    edition_revision: Option<String>,
    books: Vec<Listing>,
    identity: Option<Identity>,
}

struct Shard {
    revision: String,
    path: TempPath,
    pages: OwnedSemaphorePermit,
}

impl Shard {
    fn find(&self, query: &str) -> rusqlite::Result<Option<Listing>> {
        let db = Connection::open_with_flags(&self.path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let row = |r: &rusqlite::Row<'_>| {
            Ok(Listing {
                id: r.get(0)?,
                name: r.get(1)?,
                size: r.get(2)?,
                title: r.get(3)?,
                edition: r
                    .get::<_, Option<String>>(4)?
                    .and_then(|v| serde_json::from_str(&v).ok()),
            })
        };
        if digest(query) {
            db.query_row(
                "SELECT id,name,size,title,edition FROM books WHERE id=?1",
                [query],
                row,
            )
            .optional()
        } else {
            db.query_row("SELECT id,name,size,title,edition FROM books WHERE rowid=(SELECT rowid FROM titles WHERE titles MATCH ?1 LIMIT 1)",[crate::search::phrase(query)],row).optional()
        }
    }
}

pub fn origin(value: &str) -> Result<String, String> {
    let invalid = "Expected --index-peer HTTPS origin or HTTP loopback";
    let uri: Uri = value.parse().map_err(|_| invalid)?;
    let authority = uri.authority().ok_or(invalid)?.as_str();
    let local = matches!(uri.host(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if value.len() > 300
        || value.contains(['@', '#', '?', '\\', '%'])
        || uri.path() != "/"
        || !(uri.scheme_str() == Some("https") || (local && uri.scheme_str() == Some("http")))
        || authority.is_empty()
        || uri.host().is_none_or(str::is_empty)
    {
        return Err(invalid.into());
    }
    Ok(format!("{}://{}", uri.scheme_str().unwrap(), authority))
}

fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

struct Import {
    shard: Shard,
    pages: usize,
    last_id: String,
    hash: Sha256,
}

impl Import {
    fn new(page: &Page, space: &Arc<Semaphore>) -> Option<Self> {
        let mut pages = space.clone().try_acquire_many_owned(16).ok()?;
        let path = tempfile::NamedTempFile::new().ok()?.into_temp_path();
        let db = Connection::open(&path).ok()?;
        db.pragma_update(None, "page_size", PAGE_BYTES as u32)
            .ok()?;
        db.pragma_update(None, "max_page_count", pages.num_permits() as u32)
            .ok()?;
        db.execute_batch("CREATE TABLE books(id TEXT UNIQUE, name TEXT, size INTEGER, title TEXT, edition TEXT);
            CREATE VIRTUAL TABLE titles USING fts5(name,title,content='',tokenize='trigram case_sensitive 1');").ok()?;
        Self::trim(&db, &mut pages)?;
        Some(Self {
            shard: Shard {
                pages,
                path,
                revision: page.revision.clone(),
            },
            pages: page.pages,
            last_id: String::new(),
            hash: Sha256::new(),
        })
    }

    fn trim(db: &Connection, pages: &mut OwnedSemaphorePermit) -> Option<()> {
        let used: u32 = db
            .pragma_query_value(None, "page_count", |row| row.get(0))
            .ok()?;
        drop(pages.split(pages.num_permits().checked_sub(used as usize)?)?);
        Some(())
    }

    fn append(&mut self, page: Page, budget: &Arc<Semaphore>) -> Option<()> {
        if self.pages != page.pages || self.shard.revision != page.revision {
            return None;
        }
        let space = rustix::fs::statvfs(&*self.shard.path).ok()?;
        // Stop a remote stream before it exhausts the temporary volume.
        if space.f_bavail.saturating_mul(space.f_frsize) < 256 * 1024 * 1024 {
            return None;
        }
        let mut db = Connection::open(&self.shard.path).ok()?;
        db.execute_batch("PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;")
            .ok()?;
        // Reserve growth before SQLite can write. Return unused pages immediately.
        let extra = budget.available_permits().min(1024) as u32;
        self.shard
            .pages
            .merge(budget.clone().try_acquire_many_owned(extra).ok()?);
        db.pragma_update(
            None,
            "max_page_count",
            self.shard.pages.num_permits() as u32,
        )
        .ok()?;
        let tx = db.transaction().ok()?;
        {
            let mut insert = tx
                .prepare("INSERT INTO books VALUES (?1,?2,?3,?4,?5)")
                .ok()?;
            let mut title = tx
                .prepare("INSERT INTO titles(rowid,name,title) VALUES (?1,?2,?3)")
                .ok()?;
            for book in page.books {
                if !digest(&book.id)
                    || !openread_screen::supported(&book.name)
                    || !(1..=openread_screen::MAX_FILE_BYTES as i64).contains(&book.size)
                    || book
                        .title
                        .as_deref()
                        .is_some_and(|s| !crate::library::valid_title(s))
                    || book.edition.as_ref().is_some_and(|e| !e.valid())
                    || self.last_id >= book.id
                {
                    return None;
                }
                crate::library::hash_listing(
                    &mut self.hash,
                    &book.id,
                    &book.name,
                    book.title.as_deref(),
                );
                if let Some(e) = &book.edition {
                    e.hash(&mut self.hash)
                }
                insert
                    .execute((
                        &book.id,
                        &book.name,
                        book.size,
                        &book.title,
                        book.edition.as_ref().map(|e| e.json()),
                    ))
                    .ok()?;
                title
                    .execute((
                        tx.last_insert_rowid(),
                        book.name.to_lowercase(),
                        crate::edition::index_text(book.title.as_deref(), book.edition.as_deref()),
                    ))
                    .ok()?;
                self.last_id = book.id;
            }
        }
        tx.commit().ok()?;
        Self::trim(&db, &mut self.shard.pages)
    }
}

fn load(agent: &Agent, url: String, n: usize, identity: Option<&Identity>) -> Option<Page> {
    let mut response = agent.get(url).call().ok()?;
    if response.status() != 200 {
        return None;
    }
    let bytes = response
        .body_mut()
        .with_config()
        .limit(96 * 1024)
        .read_to_vec()
        .ok()?;
    let mut page: Page = serde_json::from_slice(&bytes).ok()?;
    if page.edition_revision.is_none() && page.books.iter().any(|b| b.edition.is_some()) {
        return None;
    }
    if let Some(revision) = page.edition_revision.take().or(page.title_revision.take()) {
        page.revision = revision;
    } else if page.books.iter().any(|b| b.title.is_some()) {
        return None;
    }
    if page.version != 2
        || page.page != n
        || page.pages <= n
        || !digest(&page.revision)
        || page.books.len() > 50
        || (page.books.is_empty() && page.pages > 1)
        || (identity.is_some() && page.identity.as_ref() != identity)
    {
        return None;
    }
    Some(page)
}

pub fn client_config() -> ureq::config::Config {
    Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(8)))
        .max_response_header_size(16384)
        .build()
}

impl Replicas {
    pub fn new(identity: Option<Identity>) -> Self {
        Self {
            shards: Default::default(),
            slots: Arc::new(Semaphore::new(8)),
            space: Arc::new(Semaphore::new(INDEX_PAGES)),
            identity,
        }
    }

    async fn refresh(
        &self,
        base: &str,
        agent: &Agent,
        identity: Option<&Identity>,
    ) -> Option<Arc<Shard>> {
        let old = self.shards.read().unwrap().get(base).cloned();
        let mut pending: Option<Import> = None;
        for n in 0usize.. {
            // Share workers by page. A huge catalog cannot monopolize a worker.
            let slot = self.slots.clone().acquire_owned().await.ok()?;
            let client = agent.clone();
            let expected = identity.cloned();
            let previous = old.clone();
            let space = self.space.clone();
            let mut url = format!("{base}/openread/v2/catalog");
            if n > 0 {
                url.push_str(&format!("/{n}"));
            }
            let batch = task::spawn_blocking(move || {
                let _slot = slot;
                let page = load(&client, url, n, expected.as_ref())?;
                if n == 0
                    && previous
                        .as_ref()
                        .is_some_and(|s| s.revision == page.revision)
                {
                    return Some(None);
                }
                let mut import = match pending {
                    Some(p) => p,
                    None => Import::new(&page, &space)?,
                };
                import.append(page, &space)?;
                Some(Some(import))
            })
            .await
            .ok()??;
            let Some(import) = batch else { return old };
            if n + 1 == import.pages {
                if format!("{:x}", import.hash.finalize()) != import.shard.revision {
                    return None;
                }
                return Some(Arc::new(import.shard));
            }
            pending = Some(import);
        }
        None
    }

    pub fn withdraw(&self, base: &str) {
        self.shards.write().unwrap().remove(base);
    }

    pub fn follow(
        &self,
        base: String,
        period: Duration,
        client: Agent,
        identity: Option<Identity>,
    ) -> task::JoinHandle<()> {
        let state = self.clone();
        tokio::spawn(async move {
            loop {
                match state.refresh(&base, &client, identity.as_ref()).await {
                    Some(next) => {
                        state.shards.write().unwrap().insert(base.clone(), next);
                    }
                    None => {
                        state.withdraw(&base);
                        // A failed public address must announce again before we retry it.
                        if identity.is_some() {
                            return;
                        }
                    }
                }
                tokio::time::sleep(period).await;
            }
        })
    }

    pub fn revision(&self) -> String {
        let mut hash = Sha256::new();
        for (origin, shard) in self.shards.read().unwrap().iter() {
            hash.update(origin);
            hash.update(shard.revision.as_bytes());
        }
        format!("{:x}", hash.finalize())
    }

    pub fn hints(&self, query: &str, page: usize) -> (Vec<serde_json::Value>, bool) {
        // Five hints per response keeps v0.14.2 readers compatible.
        let snapshot = self.shards.read().unwrap().clone();
        let mut hits: Vec<_> = snapshot
            .iter()
            .filter_map(|(origin, shard)| {
                let book = shard.find(query).ok()??;
                Some(serde_json::json!({"origin":origin,"book":book}))
            })
            .skip(page.saturating_mul(5))
            .take(6)
            .collect();
        let more = hits.len() > 5;
        hits.truncate(5);
        (hits, more)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn catalog_must_confirm_the_announced_key() {
        let identity = crate::discovery::Publisher::new("https://books.example".into()).identity;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server =
            crate::http::Host::new(crate::library::Books::new(), Some(identity.clone())).unwrap();
        let task =
            tokio::spawn(async move { axum::serve(listener, server.router()).await.unwrap() });
        let replica = Replicas::new(None);
        let client: Agent = client_config().into();
        let wrong = crate::discovery::Publisher::new(identity.origin.clone()).identity;
        assert!(
            replica
                .refresh(&base, &client, Some(&wrong))
                .await
                .is_none()
        );
        assert!(
            replica
                .refresh(&base, &client, Some(&identity))
                .await
                .is_some()
        );
        task.abort();
    }
    #[test]
    fn staging_and_published_indexes_share_space_until_last_reader_leaves() {
        let budget = Arc::new(Semaphore::new(16));
        let page = Page {
            version: 2,
            page: 0,
            pages: 1,
            revision: "0".repeat(64),
            title_revision: None,
            edition_revision: None,
            books: vec![],
            identity: None,
        };
        let mut import = Import::new(&page, &budget).unwrap();
        assert!(Import::new(&page, &budget).is_none());
        import.append(page, &budget).unwrap();
        let reading = Arc::new(import.shard);
        let held = reading.clone();
        drop(reading);
        assert!(budget.available_permits() < 16);
        drop(held);
        assert_eq!(budget.available_permits(), 16);
    }
    #[test]
    fn configured_origins_are_bare_and_secure() {
        for value in [
            "https://example.org/a",
            "https://alice@host",
            "http://host",
            "http://localhost.evil.org",
            "https://host?token",
            "https://host#x",
            "file:///books",
        ] {
            assert!(origin(value).is_err(), "{value}");
        }
        assert_eq!(
            origin("https://books.example/").unwrap(),
            "https://books.example"
        );
        assert!(origin("http://127.0.0.1:7331").is_ok());
    }
}
