// Nostr carries short-lived signed origins only. The HTTPS endpoint must
// confirm the signing key before any listing can enter the replica index.
use crate::{
    config::Config,
    replicas::{self, Replicas},
};
use futures_util::{SinkExt, StreamExt};
use nostr::prelude::{Event, EventBuilder, FinalizeEvent, Keys, Kind, Tag, Timestamp};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::{HashMap, HashSet},
    net::IpAddr,
    time::Duration,
};
use tokio::{
    sync::mpsc,
    task::JoinHandle,
    time::{self, Instant},
};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{Message, protocol::WebSocketConfig},
};
use ureq::{
    Agent,
    http::Uri,
    unversioned::{
        resolver::{DefaultResolver, ResolvedSocketAddrs, Resolver},
        transport::{DefaultConnector, NextTimeout},
    },
};

const TOPIC: &str = "openread-host-v1";
const KIND: u16 = 20743;
const LEASE: Duration = Duration::from_secs(180);
pub(crate) const RELAYS: [&str; 3] = [
    "wss://relay.damus.io",
    "wss://nos.lol",
    "wss://relay.primal.net",
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Identity {
    pub origin: String,
    pub pubkey: String,
}

#[derive(Clone)]
pub struct Publisher {
    pub identity: Identity,
    keys: Keys,
}
impl Publisher {
    pub fn new(origin: String) -> Self {
        let keys = Keys::generate();
        Self {
            identity: Identity {
                origin,
                pubkey: keys.public_key().to_hex(),
            },
            keys,
        }
    }

    fn event(&self) -> Event {
        EventBuilder::new(Kind::Custom(KIND), self.identity.origin.clone())
            .tag(Tag::hashtag(TOPIC))
            .finalize(&self.keys)
            .expect("local signing key")
    }
}

pub fn public_origin(value: &str) -> Result<String, String> {
    let invalid = "Expected a public HTTPS domain without a port or path";
    let origin = replicas::origin(value)?.to_ascii_lowercase();
    let domain = origin.strip_prefix("https://").ok_or(invalid)?;
    if domain.len() > 253
        || !domain.contains('.')
        || domain.split('.').any(|label| {
            label.is_empty()
                || label.len() > 63
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
        || !domain
            .rsplit('.')
            .next()
            .unwrap()
            .bytes()
            .any(|c| c.is_ascii_alphabetic())
        || [
            ".local",
            ".internal",
            ".localhost",
            ".lan",
            ".home",
            ".onion",
            ".arpa",
        ]
        .iter()
        .any(|suffix| domain.ends_with(suffix))
    {
        return Err(invalid.into());
    }
    Ok(origin)
}

fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => !matches!(
            v.octets(),
            [0 | 10 | 127, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 0, 0 | 2, _]
                | [192, 88, 99, _]
                | [192, 168, ..]
                | [198, 18 | 19, ..]
                | [198, 51, 100, _]
                | [203, 0, 113, _]
                | [224..=255, ..]
        ),
        IpAddr::V6(v) => {
            matches!(v.segments()[0], 0x2000..=0x3fff)
                && !matches!(
                    v.segments(),
                    [0x2001, 0..=0x1ff | 0xdb8, ..] | [0x2002, ..] | [0x3fff, ..]
                )
        }
    }
}

// Filter the actual connect addresses on every resolution, including DNS changes.
#[derive(Debug)]
struct PublicDns;
impl Resolver for PublicDns {
    fn resolve(
        &self,
        uri: &Uri,
        config: &ureq::config::Config,
        timeout: NextTimeout,
    ) -> Result<ResolvedSocketAddrs, ureq::Error> {
        let addresses = DefaultResolver::default().resolve(uri, config, timeout)?;
        if addresses
            .iter()
            .any(|addr| addr.port() != 443 || !public_ip(addr.ip()))
        {
            return Err(ureq::Error::HostNotFound);
        }
        Ok(addresses)
    }
}

fn announcement(text: &str) -> Option<Identity> {
    let (action, sub, event): (String, String, Event) = serde_json::from_str(text).ok()?;
    let now = Timestamp::now().as_secs();
    let sent = event.created_at.as_secs();
    if action != "EVENT"
        || sub != TOPIC
        || event.kind != Kind::Custom(KIND)
        || !event.tags.iter().any(|t| t.as_slice() == ["t", TOPIC])
        || sent > now + 30
        || now.saturating_sub(sent) > 90
        || event.verify().is_err()
    {
        return None;
    }
    Some(Identity {
        origin: public_origin(&event.content).ok()?,
        pubkey: event.pubkey.to_hex(),
    })
}

async fn session(
    url: &str,
    publisher: Option<&Publisher>,
    tx: &mpsc::Sender<Identity>,
) -> Option<()> {
    let config = WebSocketConfig::default()
        .max_message_size(Some(8192))
        .max_frame_size(Some(8192));
    let (mut ws, _) = time::timeout(
        Duration::from_secs(12),
        connect_async_with_config(url, Some(config), false),
    )
    .await
    .ok()?
    .ok()?;
    let req = json!(["REQ", TOPIC, {"kinds": [KIND], "#t": [TOPIC]}]);
    ws.send(Message::text(req.to_string())).await.ok()?;
    let mut tick = time::interval(Duration::from_secs(30));
    tick.set_missed_tick_behavior(time::MissedTickBehavior::Skip);
    let mut received = Instant::now();
    let mut announce = true;
    loop {
        tokio::select! {
            _ = tick.tick() => {
                if received.elapsed() > Duration::from_secs(90) { return None }
                let message = match publisher {
                    Some(p) if announce => Message::text(json!(["EVENT", p.event()]).to_string()),
                    _ => Message::Ping(Default::default()),
                };
                announce = !announce;
                time::timeout(Duration::from_secs(10), ws.send(message)).await.ok()?.ok()?;
            }
            frame = ws.next() => {
                received = Instant::now();
                match frame?.ok()? {
                    Message::Text(body) => {
                        if let Some(id) = announcement(&body) {
                            tx.send(id).await.ok()?;
                        } else if let Ok((action, sub, ..)) = serde_json::from_str::<(String,String,String)>(&body) {
                            if action == "CLOSED" && sub == TOPIC { return None }
                        } else if let Ok((action, sub)) = serde_json::from_str::<(String,String)>(&body)
                            && action == "EOSE" && sub == TOPIC {
                            eprintln!("Subscribed to OpenRead discovery on {url}");
                        }
                    }
                    Message::Close(_) => return None,
                    _ => {}
                }
            }
        }
    }
}

struct Lease {
    key: String,
    seen: Instant,
    worker: JoinHandle<()>,
}

pub fn start(state: Replicas, cfg: &Config, publisher: Option<Publisher>) {
    let period = cfg.period.min(Duration::from_secs(30));
    let trusted: Agent = replicas::client_config().into();
    for base in &cfg.peers {
        state.follow(base.clone(), period, trusted.clone(), None);
    }
    if !cfg.discovery {
        return;
    }
    let relays = if cfg.relays.is_empty() {
        RELAYS.map(String::from).to_vec()
    } else {
        cfg.relays.clone()
    };
    let mut pinned: HashSet<_> = cfg.peers.iter().cloned().collect();
    if let Some(p) = &publisher {
        pinned.insert(p.identity.origin.clone());
    }
    let (tx, mut rx) = mpsc::channel(128);

    for url in relays {
        let tx = tx.clone();
        let publisher = publisher.clone();
        tokio::spawn(async move {
            let mut retry = 2;
            loop {
                let began = Instant::now();
                session(&url, publisher.as_ref(), &tx).await;
                if began.elapsed() > Duration::from_secs(60) {
                    retry = 2;
                }
                time::sleep(Duration::from_secs(retry)).await;
                retry = (retry * 2).min(60);
            }
        });
    }
    let public = Agent::with_parts(
        replicas::client_config(),
        DefaultConnector::default(),
        PublicDns,
    );
    tokio::spawn(async move {
        let mut leases: HashMap<String, Lease> = HashMap::new();
        let mut sweep = time::interval(Duration::from_secs(10));
        loop {
            tokio::select! {
                _ = sweep.tick() => {
                    let expired: Vec<_> = leases.iter()
                        .filter(|(_, lease)| lease.seen.elapsed() > LEASE)
                        .map(|(base, _)| base.clone())
                        .collect();
                    for base in expired {
                        let lease = leases.remove(&base).unwrap();
                        lease.worker.abort();
                        let _ = lease.worker.await;
                        state.withdraw(&base);
                    }
                }
                Some(id) = rx.recv() => {
                    if pinned.contains(&id.origin) { continue }
                    if let Some(lease) = leases.get_mut(&id.origin) {
                        if !lease.worker.is_finished() {
                            if lease.key == id.pubkey { lease.seen = Instant::now(); }
                            continue
                        }
                        if lease.seen.elapsed() < Duration::from_secs(30) { continue }
                    }
                    let base = id.origin.clone();
                    let worker = state.follow(base.clone(), period, public.clone(), Some(id.clone()));
                    leases.insert(base, Lease { key: id.pubkey, seen: Instant::now(), worker });
                    // Pace new destinations independently of the number of indexed libraries.
                    time::sleep(Duration::from_millis(200)).await;
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_local_or_special_destinations_from_relays() {
        for origin in [
            "http://127.0.0.1",
            "https://localhost",
            "https://service.local",
            "https://[::1]",
            "https://10.0.0.1",
            "https://foo.example:8443",
            "https://name.example/x",
            "https://x.example?key=x",
        ] {
            assert!(public_origin(origin).is_err(), "{origin}");
        }
        assert_eq!(
            public_origin("https://Books.Example/").unwrap(),
            "https://books.example"
        );
        for ip in [
            "127.0.0.1",
            "169.254.169.254",
            "10.1.2.3",
            "192.168.1.1",
            "100.64.0.1",
            "172.16.0.1",
            "0.0.0.0",
            "::1",
            "fe80::1",
            "fd00::1",
            "::ffff:7f00:1",
            "2001:db8::1",
            "64:ff9b::1",
        ] {
            assert!(!public_ip(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["1.1.1.1", "2606:4700:4700::1111"] {
            assert!(public_ip(ip.parse().unwrap()))
        }
    }

    #[test]
    fn only_signed_fresh_announcements_are_accepted() {
        let publisher = Publisher::new("https://books.example".into());
        let event = publisher.event();
        let wire = |event: &Event| json!(["EVENT", TOPIC, event]).to_string();
        assert_eq!(
            announcement(&wire(&event)),
            Some(publisher.identity.clone())
        );
        let mut tampered = json!(["EVENT", TOPIC, event]);
        tampered[2]["content"] = json!("https://other.example");
        assert!(announcement(&tampered.to_string()).is_none());
        let expired = EventBuilder::new(Kind::Custom(KIND), "https://books.example")
            .tag(Tag::hashtag(TOPIC))
            .custom_created_at(Timestamp::from_secs(1))
            .finalize(&publisher.keys)
            .unwrap();
        assert!(announcement(&wire(&expired)).is_none());
        assert!(announcement(&json!(["EVENT", "other", event]).to_string()).is_none());
    }

    #[tokio::test]
    async fn discovery_subscribes_without_publishing_and_validates_relay_frames() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (tx, mut rx) = mpsc::channel(1);
        let task = tokio::spawn(async move { session(&url, None, &tx).await });
        let (socket, _) = listener.accept().await.unwrap();
        let mut relay = tokio_tungstenite::accept_async(socket).await.unwrap();
        let request = relay.next().await.unwrap().unwrap();
        let message: serde_json::Value = serde_json::from_str(request.to_text().unwrap()).unwrap();
        assert_eq!(message, json!(["REQ",TOPIC,{"kinds":[KIND],"#t":[TOPIC]}]));
        assert!(relay.next().await.unwrap().unwrap().is_ping());
        let publisher = Publisher::new("https://books.example".into());
        relay
            .send(Message::text(
                json!(["EVENT", TOPIC, publisher.event()]).to_string(),
            ))
            .await
            .unwrap();
        assert_eq!(
            time::timeout(Duration::from_secs(3), rx.recv())
                .await
                .unwrap(),
            Some(publisher.identity)
        );
        task.abort();
    }
}
