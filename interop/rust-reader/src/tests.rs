use super::*;
use wire::Message;

fn vectors() -> Value {
    serde_json::from_str(include_str!("../../../protocol/vectors/browser.json")).unwrap()
}

fn hex(value: &Value) -> Vec<u8> {
    let s = value.as_str().unwrap();
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

#[test]
fn room_v3_inline_examples_and_withdrawal() -> Result<()> {
    let v = vectors();
    let mut frames = Frames::default();
    let mut messages = Vec::<Message>::new();
    for example in v["inline"].as_array().unwrap() {
        let bytes = hex(&example["hex"]);
        let Step::Complete(msg) = frames.receive(&bytes, None)? else {
            panic!("expected inline")
        };
        assert_eq!(msg.name, example["action"]);
        assert_eq!(msg.meta, example["metadata"]);
        assert_eq!(msg.format, example["format"]);
        match msg.format {
            0 => assert_eq!(std::str::from_utf8(&msg.body)?, example["payload"]),
            1 => assert_eq!(
                serde_json::from_slice::<Value>(&msg.body)?,
                example["payload"]
            ),
            _ => assert_eq!(msg.body, hex(&example["payload"])),
        }
        if msg.meta.get("e").is_none() {
            assert_eq!(
                inline(&msg.name, msg.meta["r"].as_str(), msg.format, &msg.body)?,
                bytes
            );
        }
        messages.push(msg);
    }
    let body = |i: usize| serde_json::from_slice::<Value>(&messages[i].body).unwrap();
    let snapshot = Catalog::parse(&body(2))?;
    let book = Book::read(&body(4)[0])?;
    assert!(snapshot.books.contains(&book));
    let parts = book.parts(&body(6))?;
    verify_piece(&messages[8].body, book.size, &parts[0])?;
    assert!(!Catalog::parse(&body(9))?.books.contains(&book));
    for bad in v["invalidInline"].as_array().unwrap() {
        assert!(frames.receive(&hex(bad), None).is_err());
    }
    Ok(())
}

#[test]
fn negotiated_bulk_and_exact_offsets() -> Result<()> {
    let b = &vectors()["bulk"];
    let mut frames = Frames::default();
    let offer = hex(&b["offer"]);
    let r = b["metadata"]["r"].as_str().unwrap();
    for expected in [None, Some(("other", PIECE)), Some((r, 65522))] {
        let Step::Send(reply) = frames.receive(&offer, expected)? else {
            panic!()
        };
        assert_eq!(reply[1], 4);
    }
    let Step::Send(reply) = frames.receive(&offer, Some((r, PIECE)))? else {
        panic!()
    };
    assert_eq!(reply, hex(&b["accept"]));
    let chunk = |i: usize, size: usize| {
        let mut bytes = hex(&b["chunkHeaders"][i]);
        bytes.resize(14 + size, hex(&b["repeatByte"])[0]);
        bytes
    };
    assert!(frames.receive(&chunk(1, 1), None).is_err());
    assert!(matches!(
        frames.receive(&chunk(0, 65522), None)?,
        Step::More
    ));
    let Step::Complete(msg) = frames.receive(&chunk(1, 1), None)? else {
        panic!()
    };
    assert_eq!(msg.body.len(), 65523);
    assert_eq!(format!("{:x}", Sha256::digest(msg.body)), b["sha256"]);
    Ok(())
}

#[test]
fn only_explicit_numeric_offer_selects_lookup() -> Result<()> {
    for version in [
        json!(1),
        json!(1.0),
        json!("1"),
        json!(true),
        json!(2),
        Value::Null,
    ] {
        let offer = json!({"items":[],"upp":version,"volunteer":true});
        assert_eq!(
            Catalog::parse(&offer)?.operation,
            Some(if version == 1 || version == 1.0 {
                "lookup"
            } else {
                "find"
            })
        );
    }
    assert_eq!(
        Catalog::parse(&json!({"items":[],"volunteer":true}))?.operation,
        Some("find")
    );
    assert_eq!(
        Catalog::parse(&json!({"items":[],"upp":1}))?.operation,
        None
    );
    Ok(())
}

#[test]
fn vietnamese_and_isbn_selection() -> Result<()> {
    let row = json!({"name":"abc.txt","title":"Vườn độc lập","edition":{"author":"Nguyễn","isbn":"9780306406157","year":2025}});
    assert!(book::matches(&row, &fold("VƯỜN Độc LẬP Nguyễn")));
    assert!(book::matches(&row, "vuon doc lap 2025"));
    assert!(!book::matches(&row, "vuon doc lap 2024"));
    assert_eq!(isbn("0-306-40615-2")?, "9780306406157");
    assert!(book::matches(&row, &isbn("9780306406157")?));
    assert!(isbn("9780306406158").is_err());
    Ok(())
}

#[test]
fn pin_and_short_final_piece() -> Result<()> {
    let id = "a".repeat(64);
    let mut row = json!({"name":"demo.txt","id":id,"size":PIECE+1,"parts":[id,id]});
    let book = Book::read(&row)?;
    assert_eq!(book.parts(&row)?.len(), 2);
    row["name"] = json!("other.txt");
    assert!(book.parts(&row).is_err());
    row["name"] = json!("demo.txt");
    row["parts"] = json!([id]);
    assert!(book.parts(&row).is_err());
    let hash = format!("{:x}", Sha256::digest(b"a"));
    verify_piece(b"a", 1, &hash)?;
    assert!(verify_piece(b"b", 1, &hash).is_err());
    assert!(verify_piece(b"a", 2, &hash).is_err());
    Ok(())
}
