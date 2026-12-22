// Room v3 after the adapter has authenticated both endpoint and user.
use crate::{MAX, Result, check};
use serde_json::{Value, json};

pub struct Message {
    pub name: String,
    pub meta: Value,
    pub format: u8,
    pub body: Vec<u8>,
}

pub fn inline(name: &str, id: Option<&str>, format: u8, body: &[u8]) -> Result<Vec<u8>> {
    let meta = id.map(|r| json!({"r":r}).to_string()).unwrap_or_default();
    check((1..=32).contains(&name.len()) && !name.contains('\0') && format <= 2)?;
    check(36 + meta.len() + body.len() <= 16384)?;
    let mut out = vec![3, format << 4];
    out.extend(name.as_bytes());
    out.resize(34, 0);
    out.extend((meta.len() as u16).to_be_bytes());
    out.extend(meta.as_bytes());
    out.extend(body);
    Ok(out)
}

pub enum Step {
    Send(Vec<u8>),
    Complete(Message),
    More,
}

struct Bulk {
    id: [u8; 4],
    total: usize,
    stride: usize,
    msg: Message,
}

#[derive(Default)]
pub struct Frames(Option<Bulk>);

impl Frames {
    pub fn receive(&mut self, b: &[u8], expected: Option<(&str, usize)>) -> Result<Step> {
        check((2..=65536).contains(&b.len()) && b[0] == 3)?;
        if b[1] == 2 {
            let bulk = self.0.as_mut().ok_or("unexpected chunk")?;
            let offset = bulk.msg.body.len();
            check(b.len() == 14 + bulk.stride.min(bulk.total - offset))?;
            check(b[2..6] == bulk.id && b[6..14] == (offset as f64).to_be_bytes())?;
            bulk.msg.body.extend(&b[14..]);
            return Ok(if bulk.msg.body.len() == bulk.total {
                Step::Complete(self.0.take().unwrap().msg)
            } else {
                Step::More
            });
        }
        let kind = b[1] & 15;
        let format = (b[1] >> 4) & 3;
        let wide = b[1] >> 6;
        check(kind <= 1 && wide <= kind && format <= 2)?;
        let start = if kind == 0 { 36 } else { 48 };
        check((start..=16384).contains(&b.len()))?;
        let name = std::str::from_utf8(&b[2..34])?.trim_end_matches('\0');
        check(!name.is_empty() && !name.contains('\0'))?;
        let end = start + u16::from_be_bytes([b[34], b[35]]) as usize;
        check(end <= b.len())?;
        let meta = if start == end {
            json!({})
        } else {
            serde_json::from_slice(&b[start..end])?
        };
        check(meta.is_object())?;
        let mut msg = Message {
            name: name.into(),
            meta,
            format,
            body: Vec::new(),
        };
        if kind == 0 {
            msg.body.extend(&b[end..]);
            return Ok(Step::Complete(msg));
        }

        let id = b[36..40].try_into()?;
        let size = f64::from_be_bytes(b[40..48].try_into()?);
        check(end == b.len() && size > 0.0 && size.fract() == 0.0)?;
        let limit = match (name, expected) {
            ("catalog", _) if format == 1 => MAX,
            ("@_response", Some((r, limit))) if msg.meta["r"] == r => limit,
            _ => 0,
        };
        let accept = self.0.is_none() && size <= limit as f64;
        if accept {
            self.0 = Some(Bulk {
                id,
                total: size as usize,
                stride: if wide == 1 { 65522 } else { 16370 },
                msg,
            });
        }
        let mut reply = vec![3, if accept { 3 } else { 4 }];
        reply.extend(id);
        Ok(Step::Send(reply))
    }
}
