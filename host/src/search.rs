// A row number points into the same immutable, ID-sorted catalog snapshot.
// The contentless index stores postings without copying filenames or manifests.
use rusqlite::{Connection, Result};
use std::sync::Mutex;

pub struct SearchIndex(Mutex<Connection>);

pub fn phrase(query: &str) -> String {
    format!("\"{}\"", query.replace('"', "\"\""))
}

impl SearchIndex {
    pub fn build<'a>(names: impl Iterator<Item = (&'a str, Option<&'a str>)>) -> Result<Self> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch("CREATE VIRTUAL TABLE titles USING fts5(name, title, content='', tokenize='trigram case_sensitive 1')")?;
        let tx = db.transaction()?;
        {
            let mut insert =
                tx.prepare("INSERT INTO titles(rowid,name,title) VALUES (?1,?2,?3)")?;
            for (i, (name, title)) in names.enumerate() {
                insert.execute((
                    (i + 1) as i64,
                    name.to_lowercase(),
                    title.map(str::to_lowercase),
                ))?;
            }
        }
        tx.commit()?;
        Ok(Self(Mutex::new(db)))
    }

    pub fn find(&self, query: &str, limit: usize) -> Result<Vec<usize>> {
        // Bind a single literal phrase. FTS operators in a filename are just text.
        let phrase = phrase(query);
        let db = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let mut stmt = db.prepare("SELECT rowid FROM titles WHERE titles MATCH ?1 LIMIT ?2")?;
        stmt.query_map((phrase, limit as i64), |row| {
            row.get::<_, i64>(0).map(|id| id as usize - 1)
        })?
        .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn substring_search_is_literal_bounded_and_unicode_aware() {
        let index = SearchIndex::build(
            ["Chiếc Lá.pdf", "a OR b.txt", "a \"b\".txt", "another.txt"]
                .into_iter()
                .map(|s| (s, None)),
        )
        .unwrap();
        assert_eq!(index.find("ếc lá", 50).unwrap(), [0]);
        assert_eq!(index.find(" or ", 50).unwrap(), [1]);
        assert_eq!(index.find("\"b\"", 50).unwrap(), [2]);
        assert_eq!(index.find(".txt", 2).unwrap().len(), 2);
        assert!(index.find("xyz* OR another", 50).unwrap().is_empty());
    }

    #[test]
    #[ignore = "opt-in performance check with one million synthetic titles"]
    fn million_titles() {
        use std::time::Instant;
        let titles: Vec<_> = (0..1_000_000)
            .map(|i| format!("Book {i:07} - Selected essays.pdf"))
            .collect();
        let start = Instant::now();
        let index = SearchIndex::build(titles.iter().map(|s| (s.as_str(), None))).unwrap();
        println!("Index build: {:?}", start.elapsed());
        drop(titles);
        let mut timings = Vec::new();
        for i in 0..200 {
            let term = if i % 2 == 0 {
                "book".to_owned()
            } else {
                format!("book {:07}", i * 4759)
            };
            let start = Instant::now();
            let hits = index.find(&term, 50).unwrap();
            timings.push(start.elapsed());
            assert_eq!(hits.len(), if i % 2 == 0 { 50 } else { 1 });
        }
        timings.sort();
        println!(
            "FTS query, 200 samples, p50 {:?}, p95 {:?}",
            timings[99], timings[189]
        );
    }
}
