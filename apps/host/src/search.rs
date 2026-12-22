// A row number points into the same immutable, ID-sorted catalog snapshot.
// The contentless index stores postings without copying filenames or manifests.
use rusqlite::{Connection, Result};
use std::sync::Mutex;

pub struct SearchIndex(Mutex<Connection>);

pub fn phrase(query: &str) -> String {
    format!("\"{}\"", query.replace('"', "\"\""))
}

// Lowercase input. Fold Vietnamese precomposed vowels and their combining spellings.
fn fold(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut vowel = false;
    for c in text.chars() {
        let c = match c {
            'đ' => 'd',
            '\u{300}'..='\u{303}' | '\u{306}' | '\u{309}' | '\u{31b}' | '\u{323}' if vowel => {
                continue;
            }
            c if c.is_ascii() => c,
            c if "àáâãăạảấầẩẫậắằẳẵặ".contains(c) => 'a',
            c if "èéêĕẹẻẽếềểễệ".contains(c) => 'e',
            c if "ìíîĩĭỉị".contains(c) => 'i',
            c if "òóôõŏơṍọỏốồổỗộớờởỡợ".contains(c) => 'o',
            c if "ùúûũŭưṹụủứừửữự".contains(c) => 'u',
            c if "ýŷỳỵỷỹ".contains(c) => 'y',
            c => c,
        };
        vowel = matches!(c, 'a' | 'e' | 'i' | 'o' | 'u' | 'y');
        result.push(c);
    }
    result
}

// Keep native trigrams for long terms. Interleaving a reserved control character
// adds one trigram for each single letter and adjacent pair, e.g. ^a^b^.
fn with_short_terms(text: &str) -> String {
    let mut result = String::with_capacity(3 * text.len() + 2);
    result.push_str(text);
    result.push_str("\n\x01");
    for c in text.chars() {
        result.push(c);
        result.push('\x01');
    }
    result
}

fn term(text: &str) -> String {
    let mut chars = text.chars();
    match (chars.next(), chars.next(), chars.next()) {
        (Some(a), None, _) => phrase(&format!("\x01{a}\x01")),
        (Some(a), Some(b), None) => phrase(&format!("{a}\x01{b}")),
        _ => phrase(text),
    }
}

impl SearchIndex {
    #[cfg(test)]
    fn build<'a>(
        names: impl Iterator<Item = (&'a str, Option<String>, Option<String>)>,
    ) -> Result<Self> {
        Ok(Self::build_checked(names, || false)?.unwrap())
    }

    // Only a complete transaction can supply row numbers for the new revision.
    pub fn build_checked<'a>(
        names: impl Iterator<Item = (&'a str, Option<String>, Option<String>)>,
        mut under_pressure: impl FnMut() -> bool,
    ) -> Result<Option<Self>> {
        if under_pressure() {
            return Ok(None);
        }
        let mut db = Connection::open_in_memory()?;
        db.execute_batch("CREATE VIRTUAL TABLE titles USING fts5(shared,legacy,extra,content='',columnsize=0,tokenize='trigram case_sensitive 1')")?;
        let tx = db.transaction()?;
        {
            let mut insert =
                tx.prepare("INSERT INTO titles(rowid,shared,legacy,extra) VALUES (?1,?2,?3,?4)")?;
            for (i, (name, title, extra)) in names.enumerate() {
                if i != 0 && i % 4096 == 0 && under_pressure() {
                    return Ok(None);
                }
                let mut original = name.to_lowercase();
                if let Some(title) = title {
                    original.push('\n');
                    original.push_str(&title);
                }
                // Share unchanged text. Only legacy sees accent-sensitive originals;
                // only search2 sees the additional edition fields.
                let mut extra = fold(extra.as_deref().unwrap_or_default());
                let mut legacy = None;
                if !original.is_ascii() {
                    let folded = fold(&original);
                    if folded != original {
                        extra.push('\n');
                        extra.push_str(&folded);
                        legacy = Some(original.as_str());
                    }
                }
                let shared = legacy.is_none().then(|| with_short_terms(&original));
                let extra = (!extra.trim().is_empty()).then(|| with_short_terms(&extra));
                insert.execute(((i + 1) as i64, shared, legacy, extra))?;
            }
        }
        if under_pressure() {
            return Ok(None);
        }
        tx.commit()?;
        Ok(Some(Self(Mutex::new(db))))
    }

    pub fn find(&self, query: &str, limit: usize, text_search: bool) -> Result<Vec<usize>> {
        let phrase = if text_search {
            let normalized = crate::edition::isbn13(query).unwrap_or_else(|| fold(query));
            let mut terms: Vec<_> = normalized
                .split(|c: char| c.is_whitespace() || c == '\u{feff}')
                .filter(|s| !s.is_empty())
                .collect();
            if terms.is_empty() {
                return Ok(Vec::new());
            }
            terms.sort_unstable();
            terms.dedup();
            let phrases = terms.into_iter().map(term).collect::<Vec<_>>();
            format!("{{shared extra}} : ({})", phrases.join(" AND "))
        } else {
            format!("{{shared legacy}} : {}", phrase(query))
        };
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
    fn pressure_never_publishes_partial_postings() {
        for stop in 1..=3 {
            let mut probes = 0;
            let mut visited = 0;
            let names = (0..5000).map(|_| {
                visited += 1;
                ("Book.txt", None, None)
            });
            let index = SearchIndex::build_checked(names, || {
                probes += 1;
                probes == stop
            })
            .unwrap();
            assert!(index.is_none());
            match stop {
                1 => assert_eq!(visited, 0),
                2 => assert!(visited > 0 && visited < 5000),
                _ => assert_eq!(visited, 5000),
            }
        }
    }

    #[test]
    fn vietnamese_forms_fold_without_stripping_unrelated_letters() {
        for value in ["ĐƯỜNG", "đu\u{31b}o\u{31b}\u{300}ng", "đườNg"] {
            assert_eq!(fold(&value.to_lowercase()), "duong");
        }
        assert_eq!(
            fold("đỗ lê mỹ nguyễn 🍂 日本語 ü ñ"),
            "do le my nguyen 🍂 日本語 ü ñ"
        );
        let index = SearchIndex::build([("Đỗ An.txt", None, None)].into_iter()).unwrap();
        assert_eq!(index.find("do an", 50, true).unwrap(), [0]);
        assert!(index.find("do an", 50, false).unwrap().is_empty());
    }

    #[test]
    fn substring_search_is_literal_bounded_and_unicode_aware() {
        let index = SearchIndex::build(
            ["Chiếc Lá.pdf", "a OR b.txt", "a \"b\".txt", "another.txt"]
                .into_iter()
                .map(|s| (s, None, None)),
        )
        .unwrap();
        assert_eq!(index.find("ếc lá", 50, false).unwrap(), [0]);
        assert_eq!(index.find(" or ", 50, false).unwrap(), [1]);
        assert_eq!(index.find("\"b\"", 50, false).unwrap(), [2]);
        assert_eq!(index.find(".txt", 2, false).unwrap().len(), 2);
        assert!(index.find("xyz* OR another", 50, false).unwrap().is_empty());
    }

    #[test]
    fn text_terms_are_literal_and_intersect_before_the_page_limit() {
        let index = SearchIndex::build((0..120).map(|i| {
            let name = if i == 119 {
                "last \"x\".txt"
            } else {
                "first.txt"
            };
            (name, None, None)
        }))
        .unwrap();
        assert_eq!(index.find("txt", 50, true).unwrap().len(), 50);
        assert_eq!(index.find("txt \"x\"", 50, true).unwrap(), [119]);
        assert_eq!(index.find("txt st x\"", 50, true).unwrap(), [119]);
        for query in [
            "txt OR last",
            "txt *",
            "txt -first",
            "txt legacy:last",
            "txt )",
        ] {
            assert!(index.find(query, 50, true).unwrap().is_empty());
        }
    }

    fn multilingual_row(id: usize) -> (&'static str, Option<String>, Option<String>) {
        let (title, edition) = match id % 4 {
            0 => ("vườn độc lập", "nguyễn ngọc vi"),
            1 => ("the garden", "orchard en"),
            2 => ("図書館", "東京 ja"),
            _ => ("bibliothèque", "jardin fr"),
        };
        let isbn = if id.is_multiple_of(100_000) {
            " 9780306406157"
        } else {
            ""
        };
        (
            "entry.txt",
            Some(format!("{title} {id:07}")),
            Some(format!("{edition}{isbn}")),
        )
    }

    #[test]
    #[ignore = "opt-in single resident index, allow 3 GiB and five minutes"]
    fn resident_multilingual_index() {
        let start = std::time::Instant::now();
        let peak_mib = || {
            // SAFETY: getrusage writes to an allocated rusage on success.
            let mut usage = std::mem::MaybeUninit::<libc::rusage>::uninit();
            let peak = unsafe {
                assert_eq!(libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()), 0);
                usage.assume_init().ru_maxrss
            };
            peak / if cfg!(target_os = "macos") {
                1 << 20
            } else {
                1024
            }
        };
        let pressure = || {
            peak_mib() >= 3072
                || start.elapsed().as_secs() >= 300
                || crate::signaling::under_pressure()
        };
        let index = SearchIndex::build_checked((0..2_000_000).map(multilingual_row), pressure)
            .unwrap()
            .expect("resource threshold during resident build");
        let built = start.elapsed();
        let mut hits = Vec::new();
        for block in 0..20 {
            for (lang, words) in [
                "vuon nguyen vi",
                "garden orchard en",
                "図書館 東京 ja",
                "bibliothèque fr",
            ]
            .into_iter()
            .enumerate()
            {
                for offset in [0, 40008, 99996] {
                    assert!(!pressure(), "resource threshold during resident query");
                    let id = block * 100_000 + offset + lang;
                    let query = format!("{words} {id:07}");
                    let t = std::time::Instant::now();
                    assert_eq!(index.find(&query, 50, true).unwrap(), [id]);
                    hits.push(t.elapsed());
                }
            }
            assert!(
                index
                    .find(&format!("absent{block:07}"), 50, true)
                    .unwrap()
                    .is_empty()
            );
        }
        assert_eq!(
            index.find("0-306-40615-2", 50, true).unwrap(),
            (0..20).map(|i| i * 100_000).collect::<Vec<_>>()
        );
        hits.sort();
        println!(
            "resident 2000000 rows, build {built:?}, {} hits, p95 {:?}, 20 misses, 1 ISBN across 20 blocks, elapsed {:?}, peak RSS {} MiB",
            hits.len(),
            hits[227],
            start.elapsed(),
            peak_mib()
        );
    }

    // Batches bound peak memory. This measures catalog lookup only, not a
    // single resident two-million-row database or network convergence.
    #[test]
    #[ignore = "opt-in multilingual coverage across twenty local catalogs"]
    fn multilingual_catalogs() {
        let begin = std::time::Instant::now();
        let mut timings = Vec::new();
        for shard in 0..20 {
            let rows = (0..100_000).map(|i| multilingual_row(shard * 100_000 + i));
            let index = SearchIndex::build(rows).unwrap();
            for (i, words) in [
                "vuon nguyen vi",
                "garden orchard en",
                "図書館 東京 ja",
                "bibliothèque fr",
            ]
            .into_iter()
            .enumerate()
            {
                for offset in [0, 40008, 99996] {
                    let pos = i + offset;
                    let query = format!("{words} {:07}", shard * 100_000 + pos);
                    let start = std::time::Instant::now();
                    assert_eq!(index.find(&query, 50, true).unwrap(), [pos]);
                    timings.push(start.elapsed());
                }
            }
            assert_eq!(index.find("0-306-40615-2", 50, true).unwrap(), [0]);
            assert!(index.find("missing-entry", 50, true).unwrap().is_empty());
        }
        timings.sort();
        println!(
            "20 x 100000 titles, {} hits, 20 ISBN matches and 20 misses, hit p95 {:?}, workload {:?}",
            timings.len(),
            timings[227],
            begin.elapsed()
        );
    }

    #[test]
    #[ignore = "opt-in performance check with one million synthetic titles"]
    fn million_titles() {
        use std::time::Instant;
        let titles: Vec<_> = (0..1_000_000)
            .map(|i| format!("Book {i:07} - Selected essays.pdf"))
            .collect();
        let start = Instant::now();
        let index = SearchIndex::build(titles.iter().map(|s| (s.as_str(), None, None))).unwrap();
        println!("Index build: {:?}", start.elapsed());
        drop(titles);
        for text_search in [false, true] {
            let mut timings = Vec::new();
            for i in 0..200 {
                let term = if i % 2 == 0 {
                    "book".to_owned()
                } else {
                    format!("book {:07}", i * 4759)
                };
                let start = Instant::now();
                let hits = index.find(&term, 50, text_search).unwrap();
                timings.push(start.elapsed());
                assert_eq!(hits.len(), if i % 2 == 0 { 50 } else { 1 });
            }
            timings.sort();
            println!(
                "FTS query, search2={text_search}, 200 samples, p50 {:?}, p95 {:?}",
                timings[99], timings[189]
            );
        }
        for (query, count) in [
            ("ed 0999999", 1),
            ("bo es", 50),
            ("book missing", 0),
            ("selected 0999999 book", 1),
        ] {
            let start = Instant::now();
            assert_eq!(index.find(query, 50, true).unwrap().len(), count);
            println!("search2 {query:?}: {:?}", start.elapsed());
        }
    }
}
