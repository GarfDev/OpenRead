use crate::{MAX, PIECE, Result, check};
use serde_json::Value;
use unicode_normalization::UnicodeNormalization;

fn digest(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

pub fn fold(text: &str) -> String {
    let mut vowel = false;
    text.to_lowercase()
        .nfd()
        .filter_map(|c| {
            if vowel
                && "\u{0300}\u{0301}\u{0302}\u{0303}\u{0306}\u{0309}\u{031b}\u{0323}".contains(c)
            {
                return None;
            }
            vowel = "aeiouy".contains(c);
            Some(if c == 'đ' { 'd' } else { c })
        })
        .nfc()
        .collect()
}

pub fn isbn(text: &str) -> Result<String> {
    let mut code = text.replace([' ', '-'], "");
    if code.len() == 10 {
        let mut sum = 0;
        for (i, c) in code.chars().enumerate() {
            let d = if i == 9 && matches!(c, 'X' | 'x') {
                10
            } else {
                c.to_digit(10).ok_or("invalid ISBN")?
            };
            sum += d * (10 - i as u32);
        }
        check(sum % 11 == 0)?;
        code.pop();
        code.insert_str(0, "978");
    } else {
        check(code.len() == 13 && (code.starts_with("978") || code.starts_with("979")))?;
    }
    check(code.bytes().all(|c| c.is_ascii_digit()))?;
    let sum: u32 = code
        .bytes()
        .take(12)
        .zip([1, 3].into_iter().cycle())
        .map(|(d, w)| u32::from(d - b'0') * w)
        .sum();
    let canonical = format!("{}{}", &code[..12], (10 - sum % 10) % 10);
    check(code.len() == 12 || code == canonical)?;
    Ok(canonical)
}

#[derive(PartialEq)]
pub struct Book {
    pub id: String,
    pub size: usize,
    name: String,
}

impl Book {
    pub fn read(row: &Value) -> Result<Self> {
        let id = row["id"].as_str().ok_or("missing digest")?;
        let size = row["size"].as_u64().ok_or("invalid size")?;
        let name = row["name"].as_str().ok_or("missing name")?;
        check(digest(id) && (1..=262144000).contains(&size))?;
        Ok(Self {
            id: id.into(),
            size: size as usize,
            name: name.into(),
        })
    }

    pub fn parts(&self, manifest: &Value) -> Result<Vec<String>> {
        check(Self::read(manifest)? == *self && self.size <= MAX)?;
        let stem = self.name.strip_suffix(".txt").ok_or("TXT only")?;
        check(
            (1..=180).contains(&stem.len())
                && stem
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c)),
        )?;
        let parts: Vec<String> = serde_json::from_value(manifest["parts"].clone())?;
        check(parts.len() == self.size.div_ceil(PIECE) && parts.iter().all(|d| digest(d)))?;
        Ok(parts)
    }
}

pub fn matches(row: &Value, query: &str) -> bool {
    if digest(query) {
        return row["id"] == query;
    }
    let e = &row["edition"];
    let fields = [
        &row["name"],
        &row["title"],
        &e["author"],
        &e["originalTitle"],
        &e["isbn"],
        &e["publisher"],
        &e["language"],
    ];
    let mut text = fields
        .iter()
        .filter_map(|v| v.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if let Some(year) = e["year"].as_u64() {
        text.push_str(&format!("\n{year}"))
    }
    let text = fold(&text);
    query.split_whitespace().all(|word| text.contains(word))
}
