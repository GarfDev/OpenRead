use crate::edition::Edition;
use openread_screen::{accepts, supported};
use rustix::fs::{self as at, AtFlags, Mode, OFlags};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    fs::{File, Metadata, OpenOptions},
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

// Keep one directory handle for the entire session, including empty scans.
// Existing system aliases (e.g. /tmp on macOS) are allowed, but a substituted
// ancestor must not silently authorize a different tree.
pub struct Share {
    root: File,
    path: PathBuf,
    lineage: Vec<Identity>,
}

#[derive(PartialEq, Eq)]
struct Identity {
    entry: (u64, u64),
    target: Option<(u64, u64)>,
}

fn identity(path: &Path) -> io::Result<Identity> {
    let meta = path.symlink_metadata()?;
    let target = if meta.is_symlink() {
        let dir = path.metadata()?;
        Some((dir.dev(), dir.ino()))
    } else {
        None
    };
    Ok(Identity {
        entry: (meta.dev(), meta.ino()),
        target,
    })
}

impl Share {
    pub fn open(directory: &Path) -> io::Result<Arc<Self>> {
        // Strip trailing slashes and "." so O_NOFOLLOW always sees the final name.
        let path: PathBuf = std::path::absolute(directory)?.components().collect();
        let lineage = path
            .ancestors()
            .map(identity)
            .collect::<io::Result<Vec<_>>>()?;
        let root = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(&path)?;
        let metadata = root.metadata()?;
        if lineage[0].entry != (metadata.dev(), metadata.ino()) {
            return Err(io::Error::other("share changed while opening"));
        }
        let share = Arc::new(Self {
            root,
            path,
            lineage,
        });
        share.check()?;
        Ok(share)
    }

    fn check(&self) -> io::Result<()> {
        for (path, expected) in self.path.ancestors().zip(&self.lineage) {
            if identity(path)? != *expected {
                return Err(io::Error::other("share or parent directory replaced"));
            }
        }
        Ok(())
    }

    // statat fields differ in width across macOS and Linux. Compare against
    // MetadataExt for the opened file without opening every unchanged book.
    #[allow(clippy::unnecessary_cast)]
    fn entry(&self, path: &Path) -> io::Result<Stamp> {
        let m = at::statat(&self.root, leaf(path)?, AtFlags::SYMLINK_NOFOLLOW)?;
        if at::FileType::from_raw_mode(m.st_mode) != at::FileType::RegularFile
            || m.st_nlink != 1
            || !(1..=MAX_BYTES).contains(&(m.st_size as u64))
        {
            return Err(io::Error::other("invalid share entry"));
        }
        Ok(Stamp {
            dev: m.st_dev as u64,
            ino: m.st_ino as u64,
            size: m.st_size as u64,
            changed: (m.st_ctime as i64, m.st_ctime_nsec as i64),
            modified: (m.st_mtime as i64, m.st_mtime_nsec as i64),
        })
    }
}

fn leaf(path: &Path) -> io::Result<&std::ffi::OsStr> {
    path.file_name()
        .filter(|name| *name == path.as_os_str())
        .ok_or_else(|| io::Error::other("expected a single filename"))
}

pub struct Book {
    pub manifest: Manifest,
    path: PathBuf,
    share: Option<Arc<Share>>,
    stamp: Stamp,
    cache: Option<std::sync::Weak<crate::cache::Cache>>,
}

// Verify the opened handle, not just the path. A scanner or downloader must
// never follow a replacement symlink or wait on a substituted FIFO.
fn open_checked(share: Option<&Share>, path: &Path, expected: &Stamp) -> io::Result<File> {
    let file = if let Some(share) = share {
        File::from(at::openat(
            &share.root,
            leaf(path)?,
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC | OFlags::NOCTTY,
            Mode::empty(),
        )?)
    } else {
        OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)?
    };
    if stamp(&file.metadata()?).as_ref() != Some(expected) {
        return Err(io::Error::other("file identity changed"));
    }
    Ok(file)
}

impl Book {
    fn index(
        share: Option<Arc<Share>>,
        path: PathBuf,
        name: String,
        title: Option<String>,
        edition: Option<Box<Edition>>,
        original: Stamp,
        clamd: Option<&Path>,
    ) -> io::Result<Self> {
        let mut file = open_checked(share.as_deref(), &path, &original)?;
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
        if stamp(&file.metadata()?).as_ref() != Some(&original)
            || share
                .as_ref()
                .is_some_and(|dir| dir.entry(&path).ok().as_ref() != Some(&original))
        {
            return Err(io::Error::other("file changed during indexing"));
        }
        Ok(Self {
            share,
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
        let mut book = Self::index(None, path, name.to_owned(), None, None, current, clamd).ok()?;
        book.cache = Some(cache);
        Some(Arc::new(book))
    }

    fn check_share(&self) -> Option<()> {
        if let Some(share) = &self.share {
            share.check().ok()?;
            if share.entry(&self.path).ok()? != self.stamp {
                return None;
            }
        }
        Some(())
    }

    pub fn piece(&self, index: usize) -> Option<Vec<u8>> {
        if let Some(owner) = &self.cache {
            owner.upgrade()?.check().ok()?;
        }
        let hash = self.manifest.parts.get(index)?;
        self.check_share()?;
        let file = open_checked(self.share.as_deref(), &self.path, &self.stamp).ok()?;
        let offset = index * CHUNK;
        let mut bytes = vec![0; CHUNK.min(self.manifest.size as usize - offset)];
        file.read_exact_at(&mut bytes, offset as u64).ok()?;
        self.check_share()?;
        (Sha256::digest(&bytes) == hash.0).then_some(bytes)
    }
}

pub type Books = BTreeMap<String, Arc<Book>>;

pub fn valid_title(title: &str) -> bool {
    !title.is_empty() && title.trim() == title && title.encode_utf16().count() <= 160
        && !title.chars().any(|c| c.is_control() || matches!(c,
            '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

fn read_titles(share: &Share) -> io::Result<HashMap<String, serde_json::Value>> {
    let path = Path::new("openread.json");
    let expected = match share.entry(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(HashMap::new()),
        result => result?,
    };
    let file = open_checked(Some(share), path, &expected)?;
    let titles = serde_json::from_reader(io::BufReader::new(file.take(expected.size)))?;
    if share.entry(path)? != expected {
        return Err(io::Error::other("metadata changed during read"));
    }
    Ok(titles)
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

#[cfg(test)]
pub fn scan(directory: &Path, previous: &Books, clamd: Option<&Path>) -> io::Result<Books> {
    Share::open(directory)?.scan(previous, clamd)
}

impl Share {
    pub fn scan(self: &Arc<Self>, previous: &Books, clamd: Option<&Path>) -> io::Result<Books> {
        self.check()?;
        let mut titles = read_titles(self).unwrap_or_else(|_| {
            eprintln!("Cannot read openread.json. Using filenames.");
            HashMap::new()
        });
        let mut names = Vec::new();
        for entry in at::Dir::read_from(&self.root)? {
            let entry = entry?;
            let Ok(name) = entry.file_name().to_str() else {
                continue;
            };
            if supported(name) {
                names.push(name.to_owned());
            }
        }
        names.sort_unstable();
        let by_path: HashMap<_, _> = previous
            .values()
            .filter(|b| b.share.as_ref().is_some_and(|s| Arc::ptr_eq(s, self)))
            .map(|b| (&b.path, b))
            .collect();
        let mut books = Books::new();
        for name in names {
            let path = PathBuf::from(&name);
            let Ok(current) = self.entry(&path) else {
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
                None => match Book::index(
                    Some(self.clone()),
                    path,
                    name,
                    title,
                    edition,
                    current,
                    clamd,
                ) {
                    Ok(book) => Arc::new(book),
                    Err(error) => {
                        eprintln!("Skipped file: {error}");
                        continue;
                    }
                },
            };
            books.entry(book.manifest.id.clone()).or_insert(book);
        }
        self.check()?;
        Ok(books)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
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
    fn an_empty_share_stays_bound_across_replacement_and_recovers_only_on_restore() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("books");
        let original = temp.path().join("original");
        fs::create_dir(&dir).unwrap();
        let share = Share::open(&dir).unwrap();
        let empty = share.scan(&Books::new(), None).unwrap();
        assert!(empty.is_empty());
        fs::rename(&dir, &original).unwrap();
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("secret.txt"), b"outside").unwrap();
        fs::write(dir.join("openread.json"), r#"{"book.txt":"Private"}"#).unwrap();
        assert!(share.scan(&empty, None).is_err());
        // Even during a swap, relative operations can see only the selected directory.
        assert!(share.entry(Path::new("secret.txt")).is_err());
        assert!(read_titles(&share).unwrap().is_empty());
        fs::rename(&dir, temp.path().join("other")).unwrap();
        fs::rename(&original, &dir).unwrap();
        fs::write(dir.join("book.txt"), b"public").unwrap();
        let books = share.scan(&empty, None).unwrap();
        let book = books.values().next().unwrap();
        assert!(book.manifest.title.is_none());
        assert_eq!(book.piece(0).unwrap(), b"public");
        fs::rename(&dir, &original).unwrap();
        symlink(&original, &dir).unwrap();
        for path in [dir.clone(), dir.join(""), dir.join(".")] {
            assert!(Share::open(&path).is_err());
        }
        assert!(share.scan(&books, None).is_err());
        assert!(book.piece(0).is_none());
    }

    #[test]
    fn parent_substitution_is_refused_even_when_it_leads_back_to_the_same_root() {
        let temp = tempfile::tempdir().unwrap();
        let parent = temp.path().join("parent");
        let moved = temp.path().join("moved");
        let dir = parent.join("Sách và truyện");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("book.txt"), b"allowed").unwrap();
        let share = Share::open(&dir).unwrap();
        let books = share.scan(&Books::new(), None).unwrap();
        let book = books.values().next().unwrap();
        fs::rename(&parent, &moved).unwrap();
        symlink(&moved, &parent).unwrap();
        assert!(book.piece(0).is_none());
        assert!(share.scan(&books, None).is_err());
        // A stable alias explicitly selected at startup is valid, including /tmp on macOS.
        let through_alias = Share::open(&dir).unwrap();
        assert_eq!(through_alias.scan(&Books::new(), None).unwrap().len(), 1);
        let parked = temp.path().join("parked");
        fs::rename(&moved, &parked).unwrap();
        fs::create_dir(&moved).unwrap();
        fs::rename(parked.join("Sách và truyện"), &dir).unwrap();
        // Both the symlink and the selected directory still have their old inodes.
        assert!(through_alias.scan(&Books::new(), None).is_err());
        fs::remove_file(&parent).unwrap();
        fs::create_dir(&parent).unwrap();
        fs::rename(moved.join("Sách và truyện"), &dir).unwrap();
        assert!(book.piece(0).is_none());
        assert!(share.scan(&books, None).is_err());
        assert!(through_alias.scan(&Books::new(), None).is_err());
    }

    #[test]
    fn both_books_and_titles_reject_link_substitution_and_non_leaf_paths() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("books");
        fs::create_dir(&dir).unwrap();
        let share = Share::open(&dir).unwrap();
        let title = dir.join("openread.json");
        let book = dir.join("book.txt");
        let other = temp.path().join("other");
        let outside = temp.path().join("titles");
        fs::write(&outside, r#"{"book.txt":"Private"}"#).unwrap();
        fs::write(&other, b"outside").unwrap();
        fs::write(&book, b"inside").unwrap();
        fs::write(&title, r#"{"book.txt":"Public"}"#).unwrap();
        let books = share.scan(&Books::new(), None).unwrap();
        let original = books.values().next().unwrap();
        assert_eq!(original.manifest.title.as_deref(), Some("Public"));
        for invalid in [
            Path::new("../other"),
            &other,
            Path::new("nested/book.txt"),
            Path::new("./book.txt"),
        ] {
            assert!(share.entry(invalid).is_err());
            assert!(open_checked(Some(&share), invalid, &original.stamp).is_err());
        }
        fs::remove_file(&title).unwrap();
        symlink(&outside, &title).unwrap();
        let rescan = share.scan(&books, None).unwrap();
        assert!(rescan.values().next().unwrap().manifest.title.is_none());
        fs::remove_file(&title).unwrap();
        fs::hard_link(&outside, &title).unwrap();
        assert!(
            share
                .scan(&books, None)
                .unwrap()
                .values()
                .next()
                .unwrap()
                .manifest
                .title
                .is_none()
        );
        fs::hard_link(&book, temp.path().join("extra")).unwrap();
        assert!(original.piece(0).is_none());
        assert!(share.scan(&books, None).unwrap().is_empty());
        fs::remove_file(&book).unwrap();
        symlink(&other, &book).unwrap();
        assert!(original.piece(0).is_none());
        assert!(share.scan(&books, None).unwrap().is_empty());
        assert_eq!(fs::read(other).unwrap(), b"outside");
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
        let share = Share::open(&root).unwrap();
        let books = share.scan(&Books::new(), None).unwrap();
        assert_eq!(books.len(), 1);
        let book = books.values().next().unwrap();
        assert_eq!(book.manifest.name, "book.TXT");
        assert_eq!(book.piece(1).unwrap(), vec![42u8; 7]);
        assert!(book.piece(usize::MAX).is_none());
        let refreshed = share.scan(&books, None).unwrap();
        assert!(Arc::ptr_eq(book, refreshed.values().next().unwrap()));
        fs::write(&path, b"abc").unwrap();
        assert!(book.piece(0).is_none());
        let updated = share.scan(&books, None).unwrap();
        let new = &updated["ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"];
        assert_eq!(new.piece(0).unwrap(), b"abc");
        fs::remove_file(&path).unwrap();
        assert!(new.piece(0).is_none());
        fs::remove_dir_all(root).unwrap();
    }
}
