//! One content policy for the native host and the standalone browser client.
//! Format screening is not malware detection. Never execute, render or extract files.
use rawzip::{CompressionMethod, ZipArchive};
use std::collections::BTreeSet;

const MIB: usize = 1024 * 1024;
pub const MAX_FILE_BYTES: usize = 250 * MIB;
pub const EXTENSIONS: &[&str] = &[
    "epub", "pdf", "txt", "md", "fb2", "mobi", "azw", "azw3", "djvu", "djv", "cbz", "rtf", "docx",
    "odt",
];

fn deceptive(s: &str) -> bool {
    const UNSAFE: &[&str] = &[
        "exe", "dll", "com", "scr", "bat", "cmd", "ps1", "js", "vbs", "msi", "lnk", "url", "app",
        "dmg", "pkg", "sh", "jar", "apk", "hta", "iso", "docm", "xlsm",
    ];
    s.chars().any(|c| {
        c.is_control() || matches!(c, ':' | '\\' | '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
    }) || s.split('.').skip(1).any(|e|UNSAFE.contains(&e.trim().to_ascii_lowercase().as_str()))
}

pub fn supported(name: &str) -> bool {
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return false;
    };
    !stem.is_empty()
        && !name.starts_with('.')
        && !name.contains('/')
        && name.trim() == name
        && stem.encode_utf16().count() <= 180
        && !deceptive(name)
        && EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str())
}

fn any(data: &[u8], needles: &[&str]) -> bool {
    // Search the lowercase bytes without decoding binary streams as text.
    needles
        .iter()
        .any(|s| memchr::memmem::find(data, s.as_bytes()).is_some())
}

fn active(data: &[u8]) -> bool {
    any(
        data,
        &[
            "<script",
            ":script ",
            "javascript:",
            "<iframe",
            "<object",
            "<embed",
            "<!entity",
            "onload=",
            "onerror=",
            "vbaproject",
            "macroenabled",
            "oleobject",
            "ddeauto",
            "attachedtemplate",
            "targetmode=\"external\"",
            "targetmode='external'",
            "<office:scripts>",
            "xlink:href=\"file:",
        ],
    )
}

fn text(data: &[u8]) -> bool {
    std::str::from_utf8(data).is_ok() && !data.iter().any(|&b| b < 32 && !matches!(b, 9 | 10 | 13))
}

fn valid_input(name: &str, data: &[u8]) -> bool {
    supported(name)
        && (1..=MAX_FILE_BYTES).contains(&data.len())
        && !data.starts_with(b"MZ")
        && !data.starts_with(b"#!")
        && !data.starts_with(b"\x7fELF")
}

pub fn accepts(name: &str, data: &[u8]) -> bool {
    if !valid_input(name, data) {
        return false;
    }
    let ext = name.rsplit('.').next().unwrap().to_ascii_lowercase();
    match ext.as_str() {
        "epub" | "docx" | "odt" | "cbz" => archive(&ext, data).is_some(),
        "txt" | "md" | "fb2" | "rtf" => {
            if !text(data) {
                return false;
            }
            let lower = data.to_ascii_lowercase();
            let s = std::str::from_utf8(&lower)
                .unwrap()
                .trim_start_matches('\u{feff}')
                .trim();
            if s.is_empty()
                || s.starts_with("#!")
                || s.starts_with("@echo off")
                || s.starts_with("<html")
                || s.starts_with("<!doctype html")
                || s.contains("eicar-standard-antivirus-test-file")
                || active(&lower)
            {
                return false;
            }
            match ext.as_str() {
                "fb2" => {
                    s.contains("<fictionbook")
                        && s.ends_with("</fictionbook>")
                        && !s.contains("<!doctype")
                }
                "rtf" => {
                    s.starts_with("{\\rtf1")
                        && s.ends_with('}')
                        && !any(
                            &lower,
                            &[
                                "\\obj",
                                "\\field",
                                "\\bin",
                                "\\datafield",
                                "\\filetbl",
                                "\\datastore",
                            ],
                        )
                }
                _ => !s.starts_with("{\\rtf") && !s.starts_with("%pdf-"),
            }
        }
        "pdf" => pdf(&mut data.to_vec()),
        "djv" | "djvu" => {
            data.starts_with(b"AT&TFORM")
                && matches!(data.get(12..16), Some(b"DJVU" | b"DJVM"))
                && !any(&data.to_ascii_lowercase(), &["javascript:", "file:"])
        }
        "mobi" | "azw" | "azw3" => {
            if data.get(60..68) != Some(b"BOOKMOBI") || data.len() < 86 {
                return false;
            }
            let first = u32::from_be_bytes(data[78..82].try_into().unwrap()) as usize;
            first >= 86
                && first <= data.len().saturating_sub(20)
                && data.get(first + 12..first + 14) == Some(&[0, 0])
                && data.get(first + 16..first + 20) == Some(b"MOBI")
                && !active(&data.to_ascii_lowercase())
        }
        _ => false,
    }
}

fn pdf(lower: &mut [u8]) -> bool {
    if !matches!(lower.get(..7), Some(b"%PDF-1." | b"%PDF-2."))
        || !lower.trim_ascii_end().ends_with(b"%%EOF")
    {
        return false;
    }
    lower.make_ascii_lowercase();
    // Decode escaped PDF name bytes before checking action dictionaries.
    let (mut i, mut n) = (0, 0);
    while i < lower.len() {
        let mut ch = lower[i];
        if ch == b'#'
            && i + 2 < lower.len()
            && let (Some(a), Some(b)) = (
                (lower[i + 1] as char).to_digit(16),
                (lower[i + 2] as char).to_digit(16),
            )
        {
            ch = ((a * 16 + b) as u8).to_ascii_lowercase();
            i += 2;
        }
        lower[n] = ch;
        n += 1;
        i += 1;
    }
    let buf = &lower[..n];
    any(buf, &["/catalog"])
        && !buf.split(|c| *c == b'/').skip(1).any(|part| {
            let word = part
                .split(|c| c.is_ascii_whitespace() || b"[]<>()%\0".contains(c))
                .next()
                .unwrap();
            matches!(
                word,
                b"js"
                    | b"javascript"
                    | b"openaction"
                    | b"aa"
                    | b"launch"
                    | b"embeddedfile"
                    | b"embeddedfiles"
                    | b"richmedia"
                    | b"submitform"
                    | b"importdata"
                    | b"gotor"
                    | b"gotoe"
                    | b"xfa"
                    | b"encrypt"
                    | b"objstm"
            )
        })
}

fn image(ext: &str, data: &[u8]) -> bool {
    match ext {
        "jpg" | "jpeg" => data.starts_with(b"\xff\xd8\xff"),
        "png" => data.starts_with(b"\x89PNG\r\n\x1a\n"),
        "gif" => matches!(data.get(..6), Some(b"GIF87a" | b"GIF89a")),
        "webp" => data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP"),
        _ => false,
    }
}

// Accept only bounded, non-overlapping stored/deflated book resources. Never write entries to disk.
fn archive(kind: &str, data: &[u8]) -> Option<()> {
    if !data.starts_with(b"PK\x03\x04") {
        return None;
    }
    let zip = ZipArchive::from_slice(data).ok()?;
    if !(1..=2048).contains(&zip.entries_hint()) || zip.end_offset() != data.len() as u64 {
        return None;
    }
    let mut names = BTreeSet::new();
    let mut spans = Vec::new();
    let mut total = 0;
    let mut primary = false;
    let mut body = false;
    for result in zip.entries() {
        let entry = result.ok()?;
        let local = zip.get_entry(entry.wayfinder()).ok()?;
        let header = local.local_header();
        let raw = entry.file_path().as_bytes();
        if raw.len() > 512
            || header.file_path().as_bytes() != raw
            || header.flags() != entry.flags()
            || header.compression_method() != entry.compression_method()
            || entry.flags().bits() & !0x080e != 0
            || entry.mode().is_symlink()
            || names.len() >= 2048
        {
            return None;
        }
        let name = std::str::from_utf8(raw).ok()?.to_ascii_lowercase();
        if deceptive(&name)
            || name
                .trim_end_matches('/')
                .split('/')
                .any(|p| p.is_empty() || p == "." || p == ".." || p.ends_with([' ', '.']))
            || !names.insert(name.clone())
        {
            return None;
        }
        let end = local.compressed_data_range().1;
        if end > zip.directory_offset() {
            return None;
        }
        spans.push((entry.local_header_offset(), end));
        let size = usize::try_from(entry.uncompressed_size_hint()).ok()?;
        // Stored scans can approach the file limit. Bound additional expansion separately.
        if size > 16 * MIB
            || size > local.data().len().saturating_mul(200)
            || total + size > 64 * MIB + data.len()
        {
            return None;
        }
        total += size;
        let inflated;
        let content = match entry.compression_method() {
            CompressionMethod::STORE => local.data(),
            CompressionMethod::DEFLATE => {
                inflated =
                    miniz_oxide::inflate::decompress_to_vec_with_limit(local.data(), size.max(1))
                        .ok()?;
                &inflated
            }
            _ => return None,
        };
        if content.len() != size || rawzip::crc32(content) != entry.crc32() {
            return None;
        }
        if entry.is_dir() && size == 0 {
            continue;
        }
        let ext = name.rsplit('.').next()?;
        if image(ext, content) {
            if kind == "cbz" {
                primary = true;
            }
            continue;
        }
        if kind == "cbz" && name != "comicinfo.xml" {
            return None;
        }
        if name == "mimetype" {
            primary = matches!(
                (kind, content),
                ("epub", b"application/epub+zip")
                    | ("odt", b"application/vnd.oasis.opendocument.text")
            );
            if !primary {
                return None;
            }
            continue;
        }
        if matches!(ext, "ttf" | "otf" | "woff" | "woff2")
            && matches!(
                content.get(..4),
                Some(b"\x00\x01\x00\x00" | b"OTTO" | b"wOFF" | b"wOF2")
            )
        {
            continue;
        }
        if !matches!(
            ext,
            "xml"
                | "rels"
                | "opf"
                | "ncx"
                | "html"
                | "xhtml"
                | "htm"
                | "css"
                | "svg"
                | "txt"
                | "md"
        ) || !text(content)
            || name.contains("embeddings/")
            || name.contains("activex/")
            || name.contains("basic/")
            || name.contains("scripts/")
            || name == "meta-inf/encryption.xml"
        {
            return None;
        }
        let lower = content.to_ascii_lowercase();
        if active(&lower)
            || any(
                &lower,
                &[
                    "encryption-data",
                    "script:event",
                    "ms-msdt:",
                    "data:text/html",
                ],
            )
        {
            return None;
        }
        match kind {
            "epub" if matches!(ext, "xhtml" | "html" | "htm") => body = true,
            "docx" if name == "word/document.xml" => primary = any(&lower, &["<w:document"]),
            "odt" if name == "content.xml" => body = any(&lower, &["<office:document-content"]),
            _ => (),
        }
    }
    spans.sort_unstable();
    if spans.len() as u64 != zip.entries_hint()
        || spans.first()?.0 != 0
        || spans.windows(2).any(|s| s[0].1 > s[1].0)
    {
        return None;
    }
    (primary
        && match kind {
            "epub" => {
                body && names.contains("meta-inf/container.xml")
                    && names.iter().any(|n| n.ends_with(".opf"))
            }
            "docx" => names.contains("[content_types].xml"),
            "odt" => body && names.contains("meta-inf/manifest.xml"),
            "cbz" => true,
            _ => false,
        })
    .then_some(())
}

#[cfg(target_arch = "wasm32")]
mod web {
    use std::cell::RefCell;
    thread_local! {static INPUT: RefCell<Vec<u8>> = const {RefCell::new(Vec::new())};}
    #[unsafe(no_mangle)]
    pub extern "C" fn reserve(len: usize) -> *mut u8 {
        if len > super::MAX_FILE_BYTES + 1024 {
            return std::ptr::null_mut();
        }
        INPUT.with_borrow_mut(|buf| {
            buf.resize(len, 0);
            buf.as_mut_ptr()
        })
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn check(name_len: usize) -> bool {
        INPUT.with_borrow_mut(|buf| {
            buf.split_at_mut_checked(name_len)
                .is_some_and(|(name, data)| {
                    std::str::from_utf8(name).is_ok_and(|s| {
                        // Only this disposable Wasm copy can be normalized in place.
                        if s.to_ascii_lowercase().ends_with(".pdf") {
                            super::valid_input(s, data) && super::pdf(data)
                        } else {
                            super::accepts(s, data)
                        }
                    })
                })
        })
    }
}
