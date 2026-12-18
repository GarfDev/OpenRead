use crate::edition::Edition;
use openread_screen::{accepts, supported};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    fs::{self, File, Metadata, OpenOptions},
    io::{self, Read},
    os::unix::fs::{FileExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::Arc,
};

pub const CHUNK: usize = 256 * 1024;
const MAX_BYTES: u64 = openread_screen::MAX_FILE_BYTES as u64;
#[derive(Serialize, Debug)]
pub struct Manifest {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edition: Option<Box<Edition>>,
    pub size: u64,
    pub id: String,
    parts: Vec<PieceHash>,
}

// Keep hashes packed in one allocation. Only the wire format needs hex.
#[derive(Debug)]
struct PieceHash(sha2::digest::Output<Sha256>);

impl Serialize for PieceHash {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(&format_args!("{:x}", self.0))
    }
}

#[derive(PartialEq, Eq)]
struct Stamp {
    dev: u64,
    ino: u64,
    size: u64,
    changed: (i64, i64),
    modified: (i64, i64),
}

fn stamp(meta: &Metadata) -> Option<Stamp> {
    if !meta.is_file() || meta.nlink() != 1 || !(1..=MAX_BYTES).contains(&meta.len()) {
        return None;
    }
    Some(Stamp {
        dev: meta.dev(),
        ino: meta.ino(),
        size: meta.len(),
        changed: (meta.ctime(), meta.ctime_nsec()),
        modified: (meta.mtime(), meta.mtime_nsec()),
    })
}

pub struct Book {
    pub manifest: Manifest,
    path: PathBuf,
    stamp: Stamp,
    cache: Option<std::sync::Weak<crate::cache::Cache>>,
}

// Verify the opened handle, not just the path. A scanner or downloader must
// never follow a replacement symlink or wait on a substituted FIFO.
fn open_checked(path: &Path, expected: &Stamp) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    if stamp(&file.metadata()?).as_ref() != Some(expected) {
        return Err(io::Error::other("file identity changed"));
    }
    Ok(file)
}

impl Book {
    fn index(
        path: PathBuf,
        name: String,
        title: Option<String>,
        edition: Option<Box<Edition>>,
        original: Stamp,
        clamd: Option<&Path>,
    ) -> io::Result<Self> {
        let mut file = open_checked(&path, &original)?;
        let mut bytes = vec![0; original.size as usize];
        file.read_exact(&mut bytes)?;
        if !accepts(&name, &bytes) {
            return Err(io::Error::other("unsupported or suspicious content"));
        }
        if let Some(socket) = clamd {
            crate::clamd::check(socket, &bytes)?;
        }
        let parts = bytes
            .chunks(CHUNK)
            .map(|chunk| PieceHash(Sha256::digest(chunk)))
            .collect();
        if stamp(&file.metadata()?).as_ref() != Some(&original) {
            return Err(io::Error::other("file changed during indexing"));
        }
        Ok(Self {
            path,
            manifest: Manifest {
                name,
                title,
                edition,
                size: original.size,
                id: format!("{:x}", Sha256::digest(&bytes)),
                parts,
            },
            stamp: original,
            cache: None,
        })
    }

    pub fn cached(
        cache: std::sync::Weak<crate::cache::Cache>,
        path: PathBuf,
        name: &str,
        size: u64,
        previous: Option<&Arc<Self>>,
        clamd: Option<&Path>,
    ) -> Option<Arc<Self>> {
        let current = stamp(&path.symlink_metadata().ok()?)?;
        if current.size != size {
            return None;
        }
        if let Some(book) = previous.filter(|b| {
            clamd.is_none()
                && b.cache.as_ref().is_some_and(|owner| owner.ptr_eq(&cache))
                && b.path == path
                && b.stamp == current
                && b.manifest.name == name
        }) {
            return Some(book.clone());
        }
        let mut book = Self::index(path, name.to_owned(), None, None, current, clamd).ok()?;
        book.cache = Some(cache);
        Some(Arc::new(book))
    }

    pub fn piece(&self, index: usize) -> Option<Vec<u8>> {
        if let Some(owner) = &self.cache {
            owner.upgrade()?.check().ok()?;
        }
        let hash = self.manifest.parts.get(index)?;
        let file = open_checked(&self.path, &self.stamp).ok()?;
        let offset = index * CHUNK;
        let mut bytes = vec![0; CHUNK.min(self.manifest.size as usize - offset)];
        file.read_exact_at(&mut bytes, offset as u64).ok()?;
        (Sha256::digest(&bytes) == hash.0).then_some(bytes)
    }
}

pub type Books = BTreeMap<String, Arc<Book>>;

pub fn valid_title(title: &str) -> bool {
    !title.is_empty() && title.trim() == title && title.encode_utf16().count() <= 160
        && !title.chars().any(|c| c.is_control() || matches!(c,
            '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

fn read_titles(directory: &Path) -> io::Result<HashMap<String, serde_json::Value>> {
    let path = directory.join("openread.json");
    let metadata = match path.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(HashMap::new()),
        result => result?,
    };
    let expected = stamp(&metadata).ok_or_else(|| io::Error::other("invalid metadata file"))?;
    let file = open_checked(&path, &expected)?;
    Ok(serde_json::from_reader(io::BufReader::new(
        file.take(expected.size),
    ))?)
}

// An extra NUL marks a title. Untitled catalogs retain their original digest.
pub fn hash_listing(hash: &mut Sha256, id: &str, name: &str, title: Option<&str>) {
    hash.update(id.as_bytes());
    hash.update(name.as_bytes());
    hash.update([0]);
    if let Some(title) = title {
        hash.update([0]);
        hash.update(title.as_bytes());
        hash.update([0]);
    }
}

pub fn scan(directory: &Path, previous: &Books, clamd: Option<&Path>) -> io::Result<Books> {
    if !directory.symlink_metadata()?.is_dir() {
        return Err(io::Error::other("share path must be a directory"));
    }
    let mut titles = read_titles(directory).unwrap_or_else(|_| {
        eprintln!("Cannot read openread.json. Using filenames.");
        HashMap::new()
    });
    let mut paths = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if supported(&name) && entry.file_type()?.is_file() {
            paths.push((name, entry.path()))
        }
    }
    paths.sort_unstable();
    let by_path: HashMap<_, _> = previous.values().map(|b| (&b.path, b)).collect();
    let mut books = Books::new();
    for (name, path) in paths {
        let Some(current) = path.symlink_metadata().ok().as_ref().and_then(stamp) else {
            continue;
        };
        let (title, edition) = titles
            .remove(&name)
            .map(crate::edition::metadata)
            .unwrap_or_default();
        let book = match by_path.get(&path).filter(|b| {
            clamd.is_none()
                && b.stamp == current
                && b.manifest.title == title
                && b.manifest.edition == edition
        }) {
            Some(b) => Arc::clone(b),
            None => match Book::index(path, name, title, edition, current, clamd) {
                Ok(book) => Arc::new(book),
                Err(error) => {
                    eprintln!("Skipped file: {error}");
                    continue;
                }
            },
        };
        books.entry(book.manifest.id.clone()).or_insert(book);
    }
    Ok(books)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    #[test]
    fn names_and_limits() {
        for ext in openread_screen::EXTENSIONS {
            assert!(supported(&format!("Sách.{ext}")));
        }
        for name in [
            ".hidden.pdf",
            "a.pdf.exe",
            "a\u{202e}.txt",
            "a\\b.md",
            "a.txt\n",
            "../a.pdf",
        ] {
            assert!(!supported(name))
        }
    }
    #[test]
    fn hashes_reads_and_withdraws_without_following_links() {
        let root = std::env::temp_dir().join(format!("openread-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let path = root.join("book.TXT");
        fs::write(&path, vec![42u8; CHUNK + 7]).unwrap();
        fs::write(root.join("duplicate.txt"), vec![42u8; CHUNK + 7]).unwrap();
        fs::write(root.join("empty.md"), []).unwrap();
        fs::write(root.join("private.bin"), b"private").unwrap();
        symlink(root.join("private.bin"), root.join("link.epub")).unwrap();
        File::create(root.join("large.txt"))
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        let books = scan(&root, &Books::new(), None).unwrap();
        assert_eq!(books.len(), 1);
        let book = books.values().next().unwrap();
        assert_eq!(book.manifest.name, "book.TXT");
        assert_eq!(book.piece(1).unwrap(), vec![42u8; 7]);
        assert!(book.piece(usize::MAX).is_none());
        let refreshed = scan(&root, &books, None).unwrap();
        assert!(Arc::ptr_eq(book, refreshed.values().next().unwrap()));
        fs::write(&path, b"abc").unwrap();
        assert!(book.piece(0).is_none());
        let updated = scan(&root, &books, None).unwrap();
        let new = &updated["ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"];
        assert_eq!(new.piece(0).unwrap(), b"abc");
        fs::remove_file(&path).unwrap();
        assert!(new.piece(0).is_none());
        fs::remove_dir_all(root).unwrap();
    }
}
