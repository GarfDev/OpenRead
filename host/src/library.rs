use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File, Metadata, OpenOptions},
    io::{self, Read},
    os::unix::fs::{FileExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::Arc,
};

pub const CHUNK: usize = 256 * 1024;
const MAX_BYTES: u64 = 20 * 1024 * 1024;
const MAX_BOOKS: usize = 50;
const EXTENSIONS: &[&str] = &[
    "epub", "pdf", "txt", "md", "fb2", "mobi", "azw", "azw3", "kfx", "djvu", "djv", "cbz", "cbr",
    "rtf", "docx", "odt",
];

#[derive(Serialize, Debug)]
pub struct Manifest {
    name: String,
    size: u64,
    pub id: String,
    parts: Vec<String>,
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

fn supported(name: &str) -> bool {
    let Some((stem, extension)) = name.rsplit_once('.') else {
        return false;
    };
    !name.starts_with('.')
        && !stem.is_empty()
        && stem.encode_utf16().count() <= 180
        && !name.chars().any(|c| {
            c.is_control()
                || matches!(c, '/' | '\\' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        && EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())
}

pub struct Book {
    pub manifest: Manifest,
    path: PathBuf,
    file: File,
    stamp: Stamp,
}

impl Book {
    fn index(path: PathBuf, name: String, original: Stamp) -> io::Result<Self> {
        let mut file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&path)?;
        if stamp(&file.metadata()?).as_ref() != Some(&original) {
            return Err(io::Error::other("file changed before indexing"));
        }
        let mut remaining = original.size as usize;
        let mut bytes = vec![0; CHUNK];
        let mut digest = Sha256::new();
        let mut parts = Vec::new();
        while remaining > 0 {
            let block = &mut bytes[..remaining.min(CHUNK)];
            file.read_exact(block)?;
            digest.update(&*block);
            parts.push(format!("{:x}", Sha256::digest(&*block)));
            remaining -= block.len();
        }
        if stamp(&file.metadata()?).as_ref() != Some(&original) {
            return Err(io::Error::other("file changed during indexing"));
        }
        Ok(Self {
            path,
            file,
            manifest: Manifest {
                name,
                size: original.size,
                id: format!("{:x}", digest.finalize()),
                parts,
            },
            stamp: original,
        })
    }

    pub fn piece(&self, index: usize) -> Option<Vec<u8>> {
        let hash = self.manifest.parts.get(index)?;
        // An unlinked or replaced file must stop serving even before the next scan.
        if stamp(&self.path.symlink_metadata().ok()?)? != self.stamp {
            return None;
        }
        let offset = index * CHUNK;
        let mut bytes = vec![0; CHUNK.min(self.manifest.size as usize - offset)];
        self.file.read_exact_at(&mut bytes, offset as u64).ok()?;
        (format!("{:x}", Sha256::digest(&bytes)) == *hash).then_some(bytes)
    }
}

pub type Books = BTreeMap<String, Arc<Book>>;

pub fn scan(directory: &Path, previous: &Books) -> io::Result<Books> {
    if !directory.symlink_metadata()?.is_dir() {
        return Err(io::Error::other("share path must be a directory"));
    }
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
    let mut books = Books::new();
    for (name, path) in paths {
        if books.len() == MAX_BOOKS {
            eprintln!("Catalog full. Only the first {MAX_BOOKS} distinct books are shared.");
            break;
        }
        let Some(current) = path.symlink_metadata().ok().as_ref().and_then(stamp) else {
            continue;
        };
        let book = match previous
            .values()
            .find(|b| b.path == path && b.stamp == current)
        {
            Some(b) => Arc::clone(b),
            None => match Book::index(path, name, current) {
                Ok(book) => Arc::new(book),
                Err(error) => {
                    eprintln!("Skipped an unreadable or changing file: {error}");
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
        for ext in EXTENSIONS {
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
        let path = root.join("book.PDF");
        fs::write(&path, vec![42u8; CHUNK + 7]).unwrap();
        fs::write(root.join("duplicate.txt"), vec![42u8; CHUNK + 7]).unwrap();
        fs::write(root.join("empty.md"), []).unwrap();
        fs::write(root.join("private.bin"), b"private").unwrap();
        symlink(root.join("private.bin"), root.join("link.epub")).unwrap();
        File::create(root.join("large.txt"))
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        let books = scan(&root, &Books::new()).unwrap();
        assert_eq!(books.len(), 1);
        let book = books.values().next().unwrap();
        assert_eq!(book.manifest.name, "book.PDF");
        assert_eq!(book.piece(1).unwrap(), vec![42u8; 7]);
        assert!(book.piece(usize::MAX).is_none());
        let refreshed = scan(&root, &books).unwrap();
        assert!(Arc::ptr_eq(book, refreshed.values().next().unwrap()));
        fs::write(&path, b"abc").unwrap();
        assert!(book.piece(0).is_none());
        let updated = scan(&root, &books).unwrap();
        let new = &updated["ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"];
        assert_eq!(new.piece(0).unwrap(), b"abc");
        fs::remove_file(&path).unwrap();
        assert!(new.piece(0).is_none());
        fs::remove_dir_all(root).unwrap();
    }
}
