// Only local command-line pins grant authority to fetch and redistribute bytes.
use crate::{
    library::{Book, Books, CHUNK},
    replicas,
};
use rustix::fs::{self as at, AtFlags, Mode, OFlags, RenameFlags};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{self, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};

#[derive(Default)]
pub struct Options {
    pub dir: Option<PathBuf>,
    pub bytes: Option<u64>,
    pins: BTreeMap<String, Pin>,
}

struct Pin {
    origins: Vec<String>,
    id: String,
    size: u64,
    name: String,
}

impl Options {
    pub fn pin(&mut self, args: &mut impl Iterator<Item = String>) -> Result<(), String> {
        let mut next = || {
            args.next()
                .ok_or("Expected --replicate ORIGIN SHA256 SIZE NAME")
        };
        let origin = replicas::origin(&next()?)
            .map_err(|_| "Expected HTTPS or loopback HTTP replica origin")?;
        // Treat an explicit default port and its implicit spelling as one source.
        let uri = origin
            .parse::<axum::http::Uri>()
            .map_err(|_| "Invalid origin")?;
        let host = uri.host().ok_or("Missing host")?;
        let scheme = uri.scheme_str().ok_or("Missing scheme")?;
        let default_port = if scheme == "https" { 443 } else { 80 };
        let origin = match uri.port_u16() {
            None if uri.authority().is_none_or(|a| a.as_str() != host) => {
                return Err("Invalid origin port".into());
            }
            Some(0) => return Err("Invalid origin port".into()),
            Some(port) if port != default_port => {
                format!("{scheme}://{host}:{port}")
            }
            _ => format!("{scheme}://{host}"),
        };
        let id = next()?;
        let size = next()?.parse::<u64>().map_err(|_| "Invalid replica size")?;
        let name = next()?;
        if id.len() != 64
            || !id
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            || !(1..=openread_screen::MAX_FILE_BYTES as u64).contains(&size)
            || !openread_screen::supported(&name)
        {
            return Err("Invalid or duplicate replica pin".into());
        }
        if let Some(pin) = self.pins.get_mut(&id) {
            if pin.size != size
                || pin.name != name
                || pin
                    .origins
                    .iter()
                    .any(|url| url.eq_ignore_ascii_case(&origin))
            {
                return Err("Conflicting or duplicate replica pin".into());
            }
            pin.origins.push(origin);
            return Ok(());
        }
        self.pins.insert(
            id.clone(),
            Pin {
                origins: vec![origin],
                id,
                size,
                name,
            },
        );
        Ok(())
    }

    pub fn finish(self) -> Result<Option<Plan>, String> {
        match (self.dir, self.bytes, self.pins.is_empty()) {
            (None, None, true) => Ok(None),
            (Some(dir), Some(bytes), false) if dir.file_name().is_some() => {
                self.pins
                    .values()
                    .try_fold(bytes, |left, p| left.checked_sub(p.size))
                    .ok_or("Approved replicas exceed --replica-bytes")?;
                Ok(Some(Plan {
                    dir,
                    bytes,
                    pins: self.pins,
                }))
            }
            _ => Err("Use --replica-dir, --replica-bytes and --replicate together".into()),
        }
    }
}

pub struct Plan {
    dir: PathBuf,
    bytes: u64,
    pins: BTreeMap<String, Pin>,
}

pub struct Cache {
    plan: Plan,
    root: File,
    revoked: Mutex<bool>,
    retries: Mutex<BTreeMap<String, Retry>>,
}

struct Retry {
    when: Instant,
    origin: usize,
    delay: Duration,
}

impl Retry {
    // Try one approved origin per scan. Back off after a complete failed round.
    fn after_failure(now: Instant, count: usize, previous: Option<&Self>) -> Self {
        let origin = previous.map_or(1, |p| p.origin + 1) % count;
        let mut delay = previous.map_or(Duration::ZERO, |p| p.delay);
        let wait = if origin == 0 {
            delay = (delay * 2).clamp(Duration::from_secs(30), Duration::from_secs(3600));
            delay
        } else {
            Duration::from_secs(3)
        };
        Self {
            when: now + wait,
            origin,
            delay,
        }
    }
}

fn private_dir(path: &Path) -> io::Result<fs::Metadata> {
    let m = path.symlink_metadata()?;
    // SAFETY: geteuid takes no arguments and has no preconditions.
    if !m.is_dir() || m.mode() & 0o7777 != 0o700 || m.uid() != unsafe { libc::geteuid() } {
        return Err(io::Error::other(
            "Replica directory must be owned by this user and mode 0700",
        ));
    }
    Ok(m)
}

impl Plan {
    pub fn open(mut self, share: &Path) -> io::Result<Arc<Cache>> {
        let share = share.canonicalize()?;
        let path = std::path::absolute(&self.dir)?;
        let name = path
            .file_name()
            .ok_or_else(|| io::Error::other("Invalid replica path"))?;
        self.dir = path.parent().unwrap().canonicalize()?.join(name);
        if self.dir.starts_with(&share) || share.starts_with(&self.dir) {
            return Err(io::Error::other(
                "Keep replica directory separate from share",
            ));
        }
        if !self.dir.try_exists()? {
            fs::DirBuilder::new().mode(0o700).create(&self.dir)?;
        }
        // A case-insensitive filesystem can resolve distinct spellings to the same root.
        let resolved = self.dir.canonicalize()?;
        if resolved.starts_with(&share) || share.starts_with(&resolved) {
            return Err(io::Error::other(
                "Keep replica directory separate from share",
            ));
        }
        let root = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(&self.dir)?;
        root.try_lock()?;
        let cache = Arc::new(Cache {
            plan: self,
            root,
            revoked: Mutex::new(false),
            retries: Mutex::default(),
        });
        cache.remaining()?;
        Ok(cache)
    }
}

impl Cache {
    pub fn revoke(&self) {
        if let Ok(mut revoked) = self.revoked.lock() {
            *revoked = true;
        }
    }

    fn permit(&self) -> io::Result<MutexGuard<'_, bool>> {
        self.revoked
            .lock()
            .ok()
            .filter(|revoked| !**revoked)
            .ok_or_else(|| io::Error::other("Replica permission withdrawn"))
    }

    pub fn check(&self) -> io::Result<()> {
        drop(self.permit()?);
        let dir = private_dir(&self.plan.dir)?;
        let opened = self.root.metadata()?;
        if (dir.dev(), dir.ino()) != (opened.dev(), opened.ino()) {
            return Err(io::Error::other("Replica directory changed"));
        }
        Ok(())
    }

    // Charge stale and interrupted files as well. Never unlink unrecognized data.
    fn remaining(&self) -> io::Result<u64> {
        self.check()?;
        let mut left = self.plan.bytes;
        for entry in at::Dir::read_from(&self.root)? {
            let entry = entry?;
            let name = entry.file_name();
            if matches!(name.to_bytes(), b"." | b"..") {
                continue;
            }
            let stat = at::statat(&self.root, name, AtFlags::SYMLINK_NOFOLLOW)?;
            if at::FileType::from_raw_mode(stat.st_mode) != at::FileType::RegularFile
                || stat.st_nlink != 1
            {
                return Err(io::Error::other(
                    "Unexpected link or directory in replica cache",
                ));
            }
            left = left
                .checked_sub(stat.st_size as u64)
                .ok_or_else(|| io::Error::other("Replica quota exceeded"))?;
        }
        Ok(left)
    }

    pub fn append(self: &Arc<Self>, books: &mut Books, previous: &Books, clamd: Option<&Path>) {
        if self.check().is_err() {
            return;
        }
        for pin in self.plan.pins.values() {
            if books.contains_key(&pin.id) {
                continue;
            }
            if let Some(book) = Book::cached(
                Arc::downgrade(self),
                self.plan.dir.join(&pin.id),
                &pin.name,
                pin.size,
                previous.get(&pin.id),
                clamd,
            ) && book.manifest.id == pin.id
            {
                books.insert(pin.id.clone(), book);
            }
        }
    }

    pub fn refresh(
        self: &Arc<Self>,
        books: &Books,
        clamd: Option<PathBuf>,
    ) -> Option<std::thread::JoinHandle<()>> {
        let now = Instant::now();
        let retries = self.retries.lock().ok()?;
        let mut missing: Vec<_> = self
            .plan
            .pins
            .keys()
            .filter(|id| {
                !books.contains_key(*id) && retries.get(*id).is_none_or(|retry| now >= retry.when)
            })
            .map(|id| (id.clone(), retries.get(id).map_or(0, |retry| retry.origin)))
            .collect();
        drop(retries);
        // Fewer authorized options first. No remote counts or untrusted URLs.
        missing.sort_by_key(|(id, _)| self.plan.pins[id].origins.len());
        if missing.is_empty() || self.check().is_err() {
            return None;
        }
        let cache = self.clone();
        std::thread::Builder::new()
            .spawn(move || {
                let agent: ureq::Agent = replicas::client_config().into();
                let Ok(mut left) = cache.remaining() else {
                    return;
                };
                for (id, origin) in missing {
                    let pin = &cache.plan.pins[&id];
                    if left < pin.size
                        || !cache
                            .plan
                            .dir
                            .join(&id)
                            .symlink_metadata()
                            .is_err_and(|e| e.kind() == io::ErrorKind::NotFound)
                    {
                        continue;
                    }
                    let started = Instant::now();
                    let bytes = cache.fetch(pin, origin, clamd.as_deref(), |url, limit| {
                        if started.elapsed() >= Duration::from_secs(300) {
                            return None;
                        }
                        let mut response = agent.get(url).call().ok()?;
                        if response.status() != 200 {
                            return None;
                        }
                        response
                            .body_mut()
                            .with_config()
                            .limit(limit as u64)
                            .read_to_vec()
                            .ok()
                    });
                    let stored = bytes.is_some_and(|bytes| cache.store(pin, &bytes).is_ok());
                    let Ok(mut retries) = cache.retries.lock() else {
                        return;
                    };
                    if stored {
                        left -= pin.size;
                        retries.remove(&id);
                    } else {
                        let retry = Retry::after_failure(
                            Instant::now(),
                            pin.origins.len(),
                            retries.get(&id),
                        );
                        retries.insert(id, retry);
                        eprintln!(
                            "Approved replica unavailable, invalid or unwritable. Retrying later."
                        );
                    }
                }
            })
            .ok()
    }

    fn fetch(
        &self,
        pin: &Pin,
        origin: usize,
        clamd: Option<&Path>,
        mut get: impl FnMut(String, usize) -> Option<Vec<u8>>,
    ) -> Option<Vec<u8>> {
        download(pin, origin, clamd, |url, limit| {
            self.check().ok()?;
            let data = get(url, limit)?;
            self.check().ok()?;
            Some(data)
        })
    }

    fn store(&self, pin: &Pin, bytes: &[u8]) -> io::Result<()> {
        if self.remaining()? < bytes.len() as u64 {
            return Err(io::Error::other("Insufficient replica space"));
        }
        let tmp = format!(".part-{}-{}", std::process::id(), pin.id);
        let mut file = File::from(at::openat(
            &self.root,
            &tmp,
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::CLOEXEC | OFlags::NOFOLLOW,
            Mode::RUSR | Mode::WUSR,
        )?);
        let mut publish = || -> io::Result<()> {
            file.write_all(bytes)?;
            file.sync_all()?;
            self.check()?;
            // Serialize publication with shutdown. Never hold the permit across a download.
            let _permit = self.permit()?;
            at::renameat_with(
                &self.root,
                &tmp,
                &self.root,
                &pin.id,
                RenameFlags::NOREPLACE,
            )?;
            Ok(())
        };
        if let Err(e) = publish() {
            let _ = at::unlinkat(&self.root, &tmp, AtFlags::empty());
            return Err(e);
        }
        self.root.sync_all()
    }
}

#[derive(Deserialize)]
struct Manifest {
    name: String,
    size: u64,
    id: String,
    parts: Vec<String>,
}

fn download(
    pin: &Pin,
    origin: usize,
    clamd: Option<&Path>,
    mut get: impl FnMut(String, usize) -> Option<Vec<u8>>,
) -> Option<Vec<u8>> {
    let origin = pin.origins.get(origin)?;
    let manifest: Manifest = serde_json::from_slice(&get(
        format!("{}/openread/v2/manifest/{}", origin, pin.id),
        96 * 1024,
    )?)
    .ok()?;
    if manifest.name != pin.name
        || manifest.size != pin.size
        || manifest.id != pin.id
        || manifest.parts.len() != (pin.size as usize).div_ceil(CHUNK)
    {
        return None;
    }
    let mut data = Vec::with_capacity(pin.size as usize);
    for (i, hash) in manifest.parts.iter().enumerate() {
        let size = CHUNK.min(pin.size as usize - data.len());
        let part = get(
            format!("{}/openread/v1/pieces/{}/{}", origin, pin.id, i),
            size,
        )?;
        if part.len() != size || format!("{:x}", Sha256::digest(&part)) != *hash {
            return None;
        }
        data.extend_from_slice(&part);
    }
    if format!("{:x}", Sha256::digest(&data)) != pin.id
        || !openread_screen::accepts(&pin.name, &data)
    {
        return None;
    }
    if let Some(socket) = clamd {
        crate::clamd::check(socket, &data).ok()?;
    }
    Some(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::os::unix::fs::{PermissionsExt, symlink};

    fn hash(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }
    fn pin(data: &[u8]) -> Pin {
        Pin {
            origins: vec!["https://approved.invalid".into()],
            id: hash(data),
            size: data.len() as u64,
            name: "title.txt".into(),
        }
    }
    fn plan(dir: &Path, data: &[u8], bytes: u64) -> Plan {
        Plan {
            dir: dir.into(),
            bytes,
            pins: BTreeMap::from([(hash(data), pin(data))]),
        }
    }
    fn paths() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let share = root.path().join("share");
        let dir = root.path().join("replicas");
        fs::create_dir(&share).unwrap();
        (root, share, dir)
    }

    #[test]
    fn retry_rotates_only_between_approved_origins_then_backs_off() {
        let now = Instant::now();
        let mut state = None;
        for (i, seconds) in [3, 3, 30, 3, 3, 60, 3, 3, 120].into_iter().enumerate() {
            let retry = Retry::after_failure(now, 3, state.as_ref());
            assert_eq!(retry.origin, (i + 1) % 3);
            assert_eq!(retry.when - now, Duration::from_secs(seconds));
            state = Some(retry);
        }
        state = None;
        for i in 0..12 {
            let retry = Retry::after_failure(now, 1, state.as_ref());
            assert_eq!(retry.origin, 0);
            assert_eq!(retry.when - now, Duration::from_secs((30 << i).min(3600)));
            state = Some(retry);
        }
    }

    #[test]
    fn disabled_by_default_and_requires_explicit_bounded_pins() {
        let id = hash(b"one");
        let parse = |flags: &[&str]| {
            crate::config::parse(
                ["--share", "books"]
                    .iter()
                    .chain(flags)
                    .map(|x| x.to_string()),
            )
        };
        assert!(parse(&[]).unwrap().unwrap().cache.is_none());
        let opts = ["--replica-dir", "cache", "--replica-bytes", "6"];
        let first = ["--replicate", "https://example.org", &id, "3", "a.txt"];
        let second_id = hash(b"two");
        let second = ["--replicate", "http://[::1]:8080", &second_id, "3", "b.txt"];
        assert!(parse(&opts).is_err());
        assert!(parse(&first).is_err());
        assert!(
            parse(&[opts.as_slice(), &first, &second].concat())
                .unwrap()
                .unwrap()
                .cache
                .is_some()
        );
        assert!(parse(&[opts.as_slice(), &first, &first].concat()).is_err());
        for (a, b) in [
            ("https://example.org", "https://EXAMPLE.org:443/"),
            ("https://example.org:8443", "https://example.org:08443"),
            ("http://[::1]:80", "http://[::1]"),
            ("http://localhost", "http://localhost:080/"),
        ] {
            let mut one = first;
            one[1] = a;
            let mut two = first;
            two[1] = b;
            assert!(
                parse(&[opts.as_slice(), &one, &two].concat()).is_err(),
                "{a} and {b}"
            );
        }
        let exact = ["--replica-dir", "cache", "--replica-bytes", "3"];
        let backup = ["--replicate", "https://backup.invalid", &id, "3", "a.txt"];
        let plan = parse(&[exact.as_slice(), &first, &backup].concat())
            .unwrap()
            .unwrap()
            .cache
            .unwrap();
        assert_eq!(plan.pins.len(), 1);
        assert_eq!(
            plan.pins[&id].origins,
            ["https://example.org", "https://backup.invalid"]
        );
        for (i, v) in [(1, "https://EXAMPLE.ORG/"), (3, "2"), (4, "other.txt")] {
            let mut bad = backup;
            bad[i] = v;
            assert!(parse(&[exact.as_slice(), &first, &bad].concat()).is_err());
        }
        for (index, bad) in [
            (1, "http://example.org"),
            (1, "https://example.org:0"),
            (1, "https://example.org:99999"),
            (1, "https://u@host"),
            (1, "https://x/catalog"),
            (1, "http://127.1"),
            (2, "../id"),
            (3, "7"),
            (3, "0"),
            (4, "../a.txt"),
            (4, "bad.exe"),
        ] {
            let mut invalid = first;
            invalid[index] = bad;
            assert!(
                parse(&[opts.as_slice(), &invalid].concat()).is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn pinned_origin_only_checks_every_part_whole_file_screen_and_clamd() {
        let cfg = replicas::client_config();
        assert!(cfg.proxy().is_none());
        assert_eq!(cfg.max_redirects(), 0);
        assert!(cfg.timeouts().global.is_some());
        let bytes = vec![b'a'; CHUNK + 1];
        let p = pin(&bytes);
        let manifest = json!({"id":p.id,"size":p.size,"name":p.name,
            "parts":bytes.chunks(CHUNK).map(hash).collect::<Vec<_>>(),
            "origin":"https://other.invalid","urls":["http://127.0.0.1:1/"]});
        let read = |p: &Pin, m: &serde_json::Value, clamd: Option<&Path>| {
            let mut i = 0;
            download(p, 0, clamd, |url, limit| {
                if url == format!("{}/openread/v2/manifest/{}", p.origins[0], p.id) {
                    assert_eq!(limit, 96 * 1024);
                    return Some(m.to_string().into_bytes());
                }
                assert_eq!(
                    url,
                    format!("{}/openread/v1/pieces/{}/{}", p.origins[0], p.id, i)
                );
                let part = bytes.chunks(CHUNK).nth(i)?.to_vec();
                i += 1;
                assert_eq!(limit, part.len());
                Some(part)
            })
        };
        assert_eq!(read(&p, &manifest, None).unwrap(), bytes);
        assert!(read(&p, &manifest, Some(Path::new(""))).is_none());
        for (key, bad) in [
            ("id", json!(hash(b"wrong"))),
            ("name", json!("other.txt")),
            ("size", json!(1)),
            ("parts", json!([])),
            ("parts", json!([hash(&bytes[..CHUNK]), hash(b"x")])),
        ] {
            let mut m = manifest.clone();
            m[key] = bad;
            assert!(read(&p, &m, None).is_none(), "{key}")
        }
        let mut wrong = pin(&bytes);
        wrong.id = hash(b"fake");
        let mut m = manifest.clone();
        m["id"] = json!(wrong.id);
        assert!(read(&wrong, &m, None).is_none());
        let script = b"#!/bin/sh\necho no";
        let p = pin(script);
        let m = json!({"id":p.id,"size":p.size,"name":p.name,"parts":[p.id]});
        assert!(
            download(&p, 0, None, |url, _| Some(if url.contains("/manifest/") {
                m.to_string().into_bytes()
            } else {
                script.to_vec()
            }))
            .is_none()
        );
    }

    #[test]
    fn private_separate_directory_refuses_links_unsafe_modes_and_quota_overrun() {
        let (_root, share, dir) = paths();
        let data = b"book";
        assert!(plan(&share, data, 4).open(&share).is_err());
        assert!(plan(&share.join("tmp"), data, 4).open(&share).is_err());
        assert!(!share.join("tmp").exists());
        let open = || plan(&dir, data, 4).open(&share);
        let cache = open().unwrap();
        assert_eq!(dir.metadata().unwrap().mode() & 0o777, 0o700);
        assert!(open().is_err());
        let alias = dir.with_file_name("alias");
        symlink(&dir, &alias).unwrap();
        assert!(plan(&alias, data, 4).open(&share).is_err());
        let stale = dir.join("withdrawn");
        fs::write(&stale, b"x").unwrap();
        assert!(cache.store(&pin(data), data).is_err());
        assert!(!dir.join(hash(data)).exists());
        drop(cache);
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(open().is_err());
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        let file = dir.join(hash(data));
        symlink(&stale, &file).unwrap();
        assert!(open().is_err());
        fs::remove_file(&file).unwrap();
        fs::hard_link(&stale, &file).unwrap();
        assert!(open().is_err());
    }

    #[test]
    fn interrupted_files_count_towards_quota_and_shutdown_cancels_inflight_pins() {
        let (_root, share, dir) = paths();
        let data = b"book";
        let p = pin(data);
        let open = || plan(&dir, data, 6).open(&share).unwrap();
        let cache = open();
        let part = dir.join(format!(".part-{}", p.id));
        fs::write(&part, b"boo").unwrap();
        drop(cache);
        let cache = open();
        assert_eq!(cache.remaining().unwrap(), 3);
        assert!(cache.store(&p, data).is_err());
        assert_eq!(fs::read(&part).unwrap(), b"boo");
        drop(cache);
        // A previous process's partial must survive intact and does not block a retry with room.
        let cache = plan(&dir, data, 7).open(&share).unwrap();
        cache.store(&p, data).unwrap();
        assert_eq!(cache.remaining().unwrap(), 0);
        assert_eq!(fs::read(&part).unwrap(), b"boo");
        drop(cache);
        let (_root, share, dir) = paths();
        let cache = plan(&dir, data, 6).open(&share).unwrap();
        let mut count = 0;
        let m = json!({"id":p.id,"size":p.size,"name":p.name,"parts":[p.id]});
        assert!(
            cache
                .fetch(&p, 0, None, |_, _| {
                    count += 1;
                    cache.revoke();
                    Some(m.to_string().into_bytes())
                })
                .is_none()
        );
        assert_eq!(count, 1);
        assert!(cache.store(&p, data).is_err());
        assert!(!dir.join(&p.id).exists());
        assert!(cache.refresh(&Books::new(), None).is_none());
    }

    #[test]
    fn offline_restart_reverifies_local_wins_and_unpinned_files_are_never_shared() {
        let (_root, share, dir) = paths();
        let data = b"book";
        let p = pin(data);
        let open = || plan(&dir, data, 12).open(&share).unwrap();
        let cache = open();
        cache.store(&p, data).unwrap();
        assert!(cache.store(&p, b"evil").is_err());
        let file = dir.join(&p.id);
        assert_eq!(fs::read(&file).unwrap(), data);
        assert_eq!(file.metadata().unwrap().mode() & 0o777, 0o600);
        drop(cache);
        let cache = open();
        let mut books = Books::new();
        cache.append(&mut books, &Books::new(), None);
        assert_eq!(books[&p.id].piece(0).unwrap(), data);
        assert!(cache.refresh(&books, None).is_none());
        let mut rejected = Books::new();
        cache.append(&mut rejected, &books, Some(Path::new("")));
        assert!(rejected.is_empty());
        fs::write(share.join("local.txt"), data).unwrap();
        let mut local = crate::library::scan(&share, &books, None).unwrap();
        cache.append(&mut local, &books, None);
        assert_eq!(local[&p.id].manifest.name, "local.txt");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(books[&p.id].piece(0).is_none());
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        cache.revoke();
        assert!(books[&p.id].piece(0).is_none());
        drop(cache);
        plan(&dir, b"else", 12)
            .open(&share)
            .unwrap()
            .append(&mut rejected, &books, None);
        assert!(rejected.is_empty());
        fs::write(&file, b"evil").unwrap();
        assert!(books[&p.id].piece(0).is_none());
        open().append(&mut rejected, &Books::new(), None);
        assert!(rejected.is_empty());
    }
}
