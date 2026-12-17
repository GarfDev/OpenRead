// Each configured origin owns a document shard. Replicate summaries only:
// a search never performs network I/O or treats a neighbor as a local seed.
use crate::search::SearchIndex;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};
use tokio::task;
use ureq::{Agent, http::Uri};

type Shards = BTreeMap<String, Arc<Shard>>;
#[derive(Clone, Default)]
pub struct Replicas(Arc<RwLock<Shards>>);

#[derive(Deserialize, Serialize)]
struct Listing {
    id: String,
    name: String,
    size: u64,
}

#[derive(Deserialize)]
struct Page {
    version: u8,
    page: usize,
    pages: usize,
    revision: String,
    books: Vec<Listing>,
}
struct Shard {
    revision: String,
    books: Vec<Listing>,
    index: SearchIndex,
}

#[derive(Serialize)]
pub struct Hint<'a> {
    origin: &'a str,
    book: &'a Listing,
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

fn refresh(agent: &Agent, base: &str, previous: Option<Arc<Shard>>) -> Option<Arc<Shard>> {
    let start = Instant::now();
    let mut books: Vec<Listing> = Vec::new();
    let mut revision = String::new();
    let mut pages = 0;
    for n in 0..40 {
        if start.elapsed() > Duration::from_secs(15) {
            return None;
        }
        let suffix = if n == 0 {
            String::new()
        } else {
            format!("/{n}")
        };
        let mut response = agent
            .get(format!("{base}/openread/v2/catalog{suffix}"))
            .call()
            .ok()?;
        if response.status() != 200 {
            return None;
        }
        let bytes = response
            .body_mut()
            .with_config()
            .limit(96 * 1024)
            .read_to_vec()
            .ok()?;
        let page: Page = serde_json::from_slice(&bytes).ok()?;
        if page.version != 2
            || page.page != n
            || page.pages <= n
            || !digest(&page.revision)
            || page.books.len() > 50
            || (page.books.is_empty() && page.pages > 1)
        {
            return None;
        }
        if n == 0 {
            if previous
                .as_ref()
                .is_some_and(|old| old.revision == page.revision)
            {
                return previous;
            }
            revision = page.revision;
            pages = page.pages;
        } else if revision != page.revision || pages != page.pages {
            return None;
        }
        for book in page.books {
            if !digest(&book.id)
                || !openread_screen::supported(&book.name)
                || !(1..=openread_screen::MAX_FILE_BYTES as u64).contains(&book.size)
                || books.last().is_some_and(|last| last.id >= book.id)
            {
                return None;
            }
            books.push(book);
        }
        if n + 1 == pages {
            break;
        }
    }
    let index = SearchIndex::build(books.iter().map(|book| book.name.as_str())).ok()?;
    Some(Arc::new(Shard {
        revision,
        books,
        index,
    }))
}

impl Replicas {
    pub fn follow(&self, base: String, period: Duration) {
        let shards = self.0.clone();
        tokio::spawn(async move {
            let agent: Agent = Agent::config_builder()
                .proxy(None)
                .max_redirects(0)
                .timeout_global(Some(Duration::from_secs(5)))
                .max_response_header_size(16384)
                .build()
                .into();
            loop {
                let old = shards.read().unwrap().get(&base).cloned();
                let client = agent.clone();
                let url = base.clone();
                let snapshot = task::spawn_blocking(move || refresh(&client, &url, old)).await;
                match snapshot {
                    Ok(Some(next)) => {
                        shards.write().unwrap().insert(base.clone(), next);
                    }
                    _ => {
                        shards.write().unwrap().remove(&base);
                    }
                }
                tokio::time::sleep(period).await;
            }
        });
    }

    pub fn revision(&self) -> String {
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        for (origin, shard) in self.0.read().unwrap().iter() {
            hash.update(origin);
            hash.update(shard.revision.as_bytes());
        }
        format!("{:x}", hash.finalize())
    }

    pub fn hints(&self, query: &str) -> serde_json::Value {
        let snapshot = self.0.read().unwrap().clone();
        let hits: Vec<_> = snapshot
            .iter()
            .filter_map(|(origin, shard)| {
                let row = if digest(query) {
                    shard
                        .books
                        .binary_search_by(|book| book.id.as_str().cmp(query))
                        .ok()?
                } else {
                    *shard.index.find(query, 1).ok()?.first()?
                };
                Some(Hint {
                    origin,
                    book: &shard.books[row],
                })
            })
            .collect();
        serde_json::json!(hits)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
