use crate::library::valid_title;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Serialize, Deserialize, Debug, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Edition {
    #[serde(skip_serializing_if = "String::is_empty")]
    author: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    original_title: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    publisher: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    language: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    year: Option<u16>,
    #[serde(skip_serializing_if = "String::is_empty")]
    isbn: String,
}

pub fn isbn13(value: &str) -> Option<String> {
    if value.len() > 32 {
        return None;
    }
    let code = value.replace([' ', '-'], "").to_ascii_uppercase();
    let mut bytes = code.as_bytes().to_vec();
    match bytes.len() {
        10 => {
            if code == "0000000000"
                || !bytes[..9].iter().all(u8::is_ascii_digit)
                || !(bytes[9] == b'X' || bytes[9].is_ascii_digit())
            {
                return None;
            }
            let sum: usize = bytes
                .iter()
                .enumerate()
                .map(|(i, &d)| (10 - i) * if d == b'X' { 10 } else { usize::from(d - b'0') })
                .sum();
            if !sum.is_multiple_of(11) {
                return None;
            }
            bytes.pop();
            bytes.splice(..0, *b"978");
        }
        13 if (code.starts_with("978") || code.starts_with("979"))
            && bytes.iter().all(u8::is_ascii_digit) => {}
        _ => return None,
    }
    let sum: u16 = bytes[..12]
        .iter()
        .enumerate()
        .map(|(i, &d)| u16::from(d - b'0') * if i % 2 == 0 { 1 } else { 3 })
        .sum();
    let digit = b'0' + ((10 - sum % 10) % 10) as u8;
    if bytes.len() == 12 {
        bytes.push(digit)
    }
    (bytes[12] == digit).then(|| String::from_utf8(bytes).unwrap())
}

impl Edition {
    pub fn search_extra(&self) -> String {
        let year = self.year.map(|n| n.to_string()).unwrap_or_default();
        format!(
            "{}\n{}\n{year}",
            self.publisher.to_lowercase(),
            self.language
        )
    }

    pub fn valid(&self) -> bool {
        let (lang, region) = self
            .language
            .split_once('-')
            .unwrap_or((&self.language, ""));
        let language = self.language.is_empty()
            || ((2..=3).contains(&lang.len())
                && lang.bytes().all(|b| b.is_ascii_lowercase())
                && (lang == self.language
                    || ((2..=8).contains(&region.len())
                        && region
                            .bytes()
                            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()))));
        self != &Self::default()
            && language
            && [&self.author, &self.original_title, &self.publisher]
                .iter()
                .all(|s| s.is_empty() || valid_title(s))
            && self.year.is_none_or(|n| (1..=9999).contains(&n))
            && (self.isbn.is_empty() || isbn13(&self.isbn).as_ref() == Some(&self.isbn))
            && self.json().len() <= 380
    }
    pub fn json(&self) -> String {
        serde_json::to_string(self).expect("edition contains only strings and a year")
    }
    pub fn hash(&self, hash: &mut Sha256) {
        hash.update([0xff]);
        hash.update(self.json().as_bytes());
        hash.update([0]);
    }
}

// Accept the original filename-to-title mapping as well as a detailed record.
pub fn metadata(value: serde_json::Value) -> (Option<String>, Option<Box<Edition>>) {
    let title = value
        .as_str()
        .or_else(|| value.get("title")?.as_str())
        .filter(|s| valid_title(s))
        .map(str::to_owned);
    let edition = serde_json::from_value::<Edition>(value)
        .ok()
        .and_then(|mut e| {
            e.language.make_ascii_lowercase();
            e.isbn = isbn13(&e.isbn).unwrap_or_default();
            e.valid().then(|| Box::new(e))
        });
    (title, edition)
}

pub fn index_text(title: Option<&str>, edition: Option<&Edition>) -> Option<String> {
    // A network query cannot contain a newline or span two fields.
    match edition {
        None => title.map(str::to_lowercase),
        Some(e) => Some(
            [
                title.unwrap_or_default(),
                &e.author,
                &e.original_title,
                &e.isbn,
            ]
            .join("\n")
            .to_lowercase(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identities() {
        assert_eq!(isbn13("0-306-40615-2").as_deref(), Some("9780306406157"));
        assert_eq!(isbn13("0-8044-2957-X").as_deref(), Some("9780804429573"));
        for code in [
            "0000000000",
            "9780306406158",
            "1234567890128",
            "0-306-40615-1",
            "",
            "978030640615",
        ] {
            assert!(isbn13(code).is_none())
        }
        let (title, e) = metadata(
            serde_json::json!({"title":"Đảo","author":"An","language":"VI","year":2024,"isbn":"0-306-40615-2"}),
        );
        assert_eq!(title.as_deref(), Some("Đảo"));
        assert_eq!(e.unwrap().language, "vi");
        assert!(
            metadata(serde_json::json!({"author":"bad\nfield"}))
                .1
                .is_none()
        );
    }
}
