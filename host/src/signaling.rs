// Ephemeral presence only. The relay never sees SDP, queries or book listings.
use crate::{discovery::RELAYS, http::Host, rtc};
use futures_util::{SinkExt, StreamExt};
use nostr::{
    nips::nip44,
    prelude::{Event, EventBuilder, FinalizeEvent, Keys, Kind, PublicKey, Tag, Timestamp},
};
use serde_json::json;
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};
use tokio::{
    sync::{broadcast, mpsc},
    time::{self, Instant, timeout},
};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{Message, protocol::WebSocketConfig},
};

const TOPIC: &str = "openread-rtc-v1";
const OFFER: u16 = 20745;
const ANSWER: u16 = 20746;
const LIMIT: usize = 16;
const IO: Duration = Duration::from_secs(10);

#[derive(Clone)]
pub struct Signer {
    keys: Keys,
    replies: broadcast::Sender<String>,
}
impl Signer {
    fn presence(&self) -> String {
        let event = EventBuilder::new(Kind::Custom(20744), "")
            .tag(Tag::hashtag(TOPIC))
            .finalize(&self.keys)
            .expect("local key");
        json!(["EVENT", event]).to_string()
    }
    fn offer(&self, text: &str) -> Option<Event> {
        let (action, sub, event): (String, String, Event) = serde_json::from_str(text).ok()?;
        if action != "EVENT"
            || sub != TOPIC
            || event.kind != Kind::Custom(OFFER)
            || event
                .created_at
                .as_secs()
                .abs_diff(Timestamp::now().as_secs())
                > 30
            || event.tags.len() != 1
            || event.tags.first()?.as_slice() != ["p", &self.keys.public_key().to_hex()]
            || event.verify().is_err()
        {
            return None;
        }
        Some(event)
    }
    pub fn answer(&self, offer: &Event, sdp: &str) -> Option<()> {
        let payload = json!({"offer":offer.id.to_hex(),"sdp":sdp,"catalog":true}).to_string();
        let body = nip44::encrypt(
            self.keys.secret_key(),
            &offer.pubkey,
            payload,
            nip44::Version::V2,
        )
        .ok()?;
        let event = EventBuilder::new(Kind::Custom(ANSWER), body)
            .tag(Tag::public_key(offer.pubkey))
            .finalize(&self.keys)
            .ok()?;
        self.replies
            .send(json!(["EVENT", event]).to_string())
            .ok()?;
        Some(())
    }
}

async fn relay(url: &str, signer: &Signer, tx: &mpsc::Sender<String>) -> Option<()> {
    let config = WebSocketConfig::default()
        .max_message_size(Some(32768))
        .max_frame_size(Some(32768));
    let (mut ws, _) = timeout(IO, connect_async_with_config(url, Some(config), false))
        .await
        .ok()?
        .ok()?;
    let mut replies = signer.replies.subscribe();
    let sub = json!(["REQ",TOPIC,{"kinds":[OFFER],"#p":[signer.keys.public_key().to_hex()]}]);
    timeout(IO, ws.send(Message::text(sub.to_string())))
        .await
        .ok()?
        .ok()?;
    let mut tick = time::interval(Duration::from_secs(15));
    tick.set_missed_tick_behavior(time::MissedTickBehavior::Skip);
    let mut last = Instant::now();
    loop {
        let msg = tokio::select! {
            _ = tick.tick() => {
                if last.elapsed() > Duration::from_secs(60) { return None }
                timeout(IO, ws.send(Message::Ping(Default::default()))).await.ok()?.ok()?;
                signer.presence()
            },
            reply = replies.recv() => reply.ok()?,
            frame = ws.next() => {
                last = Instant::now();
                match frame?.ok()? {
                    Message::Text(text) => {
                        let prefix = text.trim_start().strip_prefix('[').unwrap_or_default().trim_start();
                        if prefix.starts_with("\"CLOSED\"") { return None }
                        if prefix.starts_with("\"EVENT\"") {
                            let _ = tx.try_send(text.to_string());
                        }
                    },
                    Message::Close(_) => return None,
                    _ => {}
                }
                continue
            }
        };
        timeout(IO, ws.send(Message::text(msg))).await.ok()?.ok()?;
    }
}

pub fn start(host: Host, urls: &[String]) {
    let urls = if urls.is_empty() {
        RELAYS.map(String::from).to_vec()
    } else {
        urls.to_vec()
    };
    // Local test relays must not cause traffic to Internet STUN servers.
    let stun = urls.iter().any(|url| url.starts_with("wss:"));
    let signer = Signer {
        keys: Keys::generate(),
        replies: broadcast::channel(32).0,
    };
    let (tx, mut rx) = mpsc::channel(64);
    for url in urls {
        let tx = tx.clone();
        let signer = signer.clone();
        tokio::spawn(async move {
            loop {
                relay(&url, &signer, &tx).await;
                time::sleep(Duration::from_secs(5)).await;
            }
        });
    }
    tokio::spawn(async move {
        let mut seen = HashMap::new();
        let mut active = HashSet::<PublicKey>::new();
        let mut sessions = tokio::task::JoinSet::new();
        let mut window = Instant::now();
        let mut budget = 64;
        loop {
            let text = tokio::select! {
                Some(done) = sessions.join_next(), if !sessions.is_empty() => {
                    if let Ok(key) = done { active.remove(&key); }
                    continue
                }
                Some(text) = rx.recv() => text,
                else => break
            };
            if window.elapsed() >= Duration::from_secs(5) {
                window = Instant::now();
                budget = 64
            }
            if budget == 0 || sessions.len() >= LIMIT {
                continue;
            }
            budget -= 1;
            let Some(event) = signer.offer(&text) else {
                continue;
            };
            seen.retain(|_, at: &mut Instant| at.elapsed() < Duration::from_secs(65));
            let key = event.pubkey;
            if seen.len() >= 128 || seen.contains_key(&event.id) || active.contains(&key) {
                continue;
            }
            seen.insert(event.id, Instant::now());
            let Ok(sdp) = nip44::decrypt(signer.keys.secret_key(), &key, &event.content) else {
                continue;
            };
            active.insert(key);
            let host = host.clone();
            let signer = signer.clone();
            sessions.spawn(async move {
                rtc::serve(host, signer, event, sdp, stun).await;
                key
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_accept_fresh_offers_signed_for_this_process() {
        let signer = Signer {
            keys: Keys::generate(),
            replies: broadcast::channel(1).0,
        };
        let client = Keys::generate();
        let offer = |key, time| {
            EventBuilder::new(Kind::Custom(OFFER), "ciphertext")
                .tag(Tag::public_key(key))
                .custom_created_at(time)
                .finalize(&client)
                .unwrap()
        };
        let wire = |event| json!(["EVENT", TOPIC, event]).to_string();
        let key = signer.keys.public_key();
        let now = Timestamp::now();
        let valid = wire(offer(key, now));
        assert!(signer.offer(&valid).is_some());
        assert!(
            signer
                .offer(&valid.replace("ciphertext", "tampered"))
                .is_none()
        );
        assert!(
            signer
                .offer(&wire(offer(client.public_key(), now)))
                .is_none()
        );
        assert!(
            signer
                .offer(&wire(offer(key, Timestamp::from_secs(1))))
                .is_none()
        );
    }
}
