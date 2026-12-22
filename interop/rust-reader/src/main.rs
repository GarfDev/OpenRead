mod book;
#[cfg(test)]
mod tests;
mod wire;

use base64::{Engine, engine::general_purpose::STANDARD};
use book::{Book, fold, isbn};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{env, io::Write, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{ChildStdin, ChildStdout, Command},
    time::{Instant, sleep_until, timeout},
};
use uuid::Uuid;
use wire::{Frames, Step, inline};

const PIECE: usize = 262144;
const MAX: usize = 4 * 1024 * 1024;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn check(ok: bool) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err("unexpected data or state".into())
    }
}

#[derive(Default)]
struct Catalog {
    books: Vec<Book>,
    operation: Option<&'static str>,
}

impl Catalog {
    fn parse(value: &Value) -> Result<Self> {
        let items = value["items"]
            .as_array()
            .ok_or("compact catalog required")?;
        check(items.len() <= 50)?;
        let mut books = Vec::<Book>::new();
        for item in items {
            let book = Book::read(item)?;
            check(!books.iter().any(|b| b.id == book.id))?;
            books.push(book);
        }
        let operation =
            (value["volunteer"] == true).then_some(if value["upp"].as_f64() == Some(1.0) {
                "lookup"
            } else {
                "find"
            });
        Ok(Self { books, operation })
    }
}

struct Reader {
    input: BufReader<ChildStdout>,
    output: ChildStdin,
    frames: Frames,
    catalog: Catalog,
    next_search: Instant,
}

impl Reader {
    async fn send(&mut self, frame: &[u8]) -> Result<()> {
        let mut line = STANDARD.encode(frame);
        line.push('\n');
        self.output.write_all(line.as_bytes()).await?;
        Ok(())
    }

    async fn line(&mut self) -> Result<Vec<u8>> {
        let mut line = Vec::new();
        (&mut self.input)
            .take(90000)
            .read_until(b'\n', &mut line)
            .await?;
        check(line.pop() == Some(b'\n'))?;
        Ok(line)
    }

    // With no request, wait for the next snapshot. During a request, only
    // a correlated explicit refusal returns None. A disconnect is an error.
    async fn receive(
        &mut self,
        request: Option<(&str, usize)>,
        pin: Option<&Book>,
    ) -> Result<Option<Vec<u8>>> {
        loop {
            let bytes = STANDARD.decode(self.line().await?)?;
            let msg = match self.frames.receive(&bytes, request)? {
                Step::Send(answer) => {
                    self.send(&answer).await?;
                    continue;
                }
                Step::More => continue,
                Step::Complete(msg) => msg,
            };
            let id = msg.meta["r"].as_str();
            match msg.name.as_str() {
                "catalog" => {
                    check(msg.format == 1)?;
                    self.catalog = Catalog::parse(&serde_json::from_slice(&msg.body)?)?;
                    if let Some(book) = pin {
                        check(self.catalog.books.contains(book))?
                    }
                    if request.is_none() {
                        return Ok(None);
                    }
                }
                "@_leave" => return Err("publisher left".into()),
                "@_ping" if id.is_some() => self.send(&inline("@_response", id, 0, b"")?).await?,
                "@_response" => {
                    let Some((r, limit)) = request else { continue };
                    if id != Some(r) {
                        continue;
                    }
                    check(msg.body.len() <= limit)?;
                    if let Some(error) = msg.meta.get("e") {
                        check(
                            error.is_string()
                                && msg.format == 1
                                && serde_json::from_slice::<Value>(&msg.body)?.is_null(),
                        )?;
                        return Ok(None);
                    }
                    check(msg.format == if limit == PIECE { 2 } else { 1 })?;
                    return Ok(Some(msg.body));
                }
                _ => {}
            }
        }
    }

    async fn ask(
        &mut self,
        action: &str,
        data: Value,
        pin: Option<&Book>,
    ) -> Result<Option<Vec<u8>>> {
        let (limit, seconds) = match action {
            "manifest" => (98304, 12),
            "piece" => (PIECE, 12),
            "lookup" | "find" => (32768, 4),
            _ => return Err("unknown operation".into()),
        };
        let rid = Uuid::new_v4().to_string();
        let frame = if action == "manifest" {
            inline(
                action,
                Some(&rid),
                0,
                data.as_str().ok_or("missing digest")?.as_bytes(),
            )?
        } else {
            inline(action, Some(&rid), 1, &serde_json::to_vec(&data)?)?
        };
        timeout(Duration::from_secs(seconds), async {
            self.send(&frame).await?;
            self.receive(Some((&rid, limit)), pin).await
        })
        .await?
    }

    async fn search(&mut self, query: &str, pin: Option<&Book>) -> Result<Vec<Value>> {
        sleep_until(self.next_search).await;
        let action = self.catalog.operation.ok_or("no volunteer")?;
        let data = if action == "lookup" {
            json!({"query":query})
        } else {
            json!({"query":query,"leaf":true})
        };
        let body = self.ask(action, data, pin).await?.ok_or("search refused")?;
        self.next_search = Instant::now() + Duration::from_millis(310);
        check(self.catalog.operation == Some(action))?;
        let hits: Vec<Value> = serde_json::from_slice(&body)?;
        check(hits.len() <= 20)?;
        for hit in &hits {
            check(
                hit.get("parts").is_none()
                    && self.catalog.books.contains(&Book::read(hit)?)
                    && book::matches(hit, query),
            )?;
        }
        Ok(hits)
    }

    async fn run(&mut self, options: Options) -> Result<()> {
        check(timeout(Duration::from_secs(30), self.line()).await?? == b"READY")?;
        let empty = json!({"books":[],"items":[],"largeFiles":true,"wanted":""});
        self.send(&inline("catalog", None, 1, &serde_json::to_vec(&empty)?)?)
            .await?;
        timeout(Duration::from_secs(12), self.receive(None, None)).await??;
        let mode = self.catalog.operation.ok_or("no volunteer")?;
        eprintln!("Selected {mode}");
        if let Some(expected) = options.expect {
            check(mode == expected)?
        }
        let hits = self.search(&options.query, None).await?;
        check(hits.len() == 1)?;
        let book = Book::read(&hits[0])?;
        let id = &book.id;
        if let Some(isbn) = &options.isbn {
            let editions = self.search(isbn, Some(&book)).await?;
            check(
                editions
                    .iter()
                    .any(|v| v["id"] == *id && v["edition"]["isbn"] == *isbn),
            )?;
            eprintln!("Title and ISBN agree");
        }
        let raw = self
            .ask("manifest", json!(id), Some(&book))
            .await?
            .ok_or("manifest refused")?;
        let parts = book.parts(&serde_json::from_slice(&raw)?)?;
        let mut whole = Sha256::new();
        let mut received = 0;
        for (i, hash) in parts.iter().enumerate() {
            let piece = self
                .ask("piece", json!({"id":id,"index":i}), Some(&book))
                .await?
                .ok_or("piece refused")?;
            verify_piece(&piece, book.size - received, hash)?;
            whole.update(&piece);
            received += piece.len();
            eprintln!("Verified piece {i} {} B", piece.len());
        }
        check(received == book.size && format!("{:x}", whole.finalize()) == *id)?;
        println!(
            "{}",
            json!({"verified":id,"size":received,"pieces":parts.len(),"hits":hits.len()})
        );
        std::io::stdout().flush()?;
        if options.watch {
            timeout(Duration::from_secs(15), async {
                while self.catalog.books.iter().any(|b| b.id == *id) {
                    self.receive(None, None).await?;
                }
                Ok::<_, Box<dyn std::error::Error>>(())
            })
            .await??;
            check(self.search(&options.query, None).await?.is_empty())?;
            if let Some(isbn) = &options.isbn {
                check(self.search(isbn, None).await?.is_empty())?;
            }
            check(self.ask("manifest", json!(id), None).await?.is_none())?;
            check(
                self.ask("piece", json!({"id":id,"index":0}), None)
                    .await?
                    .is_none(),
            )?;
            check(!self.catalog.books.iter().any(|b| b.id == *id))?;
            println!("{}", json!({"withdrawn":id,"refused":["manifest","piece"]}));
        }
        Ok(())
    }
}

fn verify_piece(bytes: &[u8], remaining: usize, hash: &str) -> Result<()> {
    check(bytes.len() == remaining.min(PIECE) && format!("{:x}", Sha256::digest(bytes)) == hash)
}

struct Options {
    query: String,
    isbn: Option<String>,
    expect: Option<String>,
    watch: bool,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let mut args = env::args().skip(1);
    let relay = args.next().ok_or("expected loopback relay")?;
    let input = args.next().ok_or("expected query")?;
    let query = isbn(&input).unwrap_or_else(|_| fold(input.trim()));
    check((3..=192).contains(&query.chars().count()) && !query.chars().any(char::is_control))?;
    let mut options = Options {
        query,
        isbn: None,
        expect: None,
        watch: false,
    };
    let mut fetch = false;
    while let Some(flag) = args.next() {
        match flag.as_str() {
            "--fetch" => fetch = true,
            "--watch" => options.watch = true,
            "--expect" => options.expect = Some(args.next().ok_or("expected operation")?),
            "--isbn" => options.isbn = Some(isbn(&args.next().ok_or("expected ISBN")?)?),
            _ => return Err("unknown argument".into()),
        }
    }
    if !fetch {
        return Err("explicit --fetch required".into());
    }
    let mut child = Command::new("node")
        .arg("transport.mjs")
        .arg(relay)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut reader = Reader {
        input: BufReader::new(child.stdout.take().unwrap()),
        output: child.stdin.take().unwrap(),
        frames: Frames::default(),
        catalog: Catalog::default(),
        next_search: Instant::now(),
    };
    let result = reader.run(options).await;
    drop(reader);
    let status = timeout(Duration::from_secs(6), child.wait()).await??;
    result?;
    check(status.success())
}
