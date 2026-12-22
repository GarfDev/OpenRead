// Ephemeral presence only. The relay never sees SDP, queries or book listings.
use crate::{discovery::RELAYS, http::Host, rtc};
use futures_util::{SinkExt, StreamExt};
use nostr::{
    nips::nip44,
    prelude::{Event, EventBuilder, EventId, FinalizeEvent, Keys, Kind, PublicKey, Tag, Timestamp},
};
use serde_json::json;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{Semaphore, broadcast, mpsc},
    time::{self, Instant, timeout},
};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{Message, protocol::WebSocketConfig},
};

const TOPIC: &str = "openread-rtc-v1";
const OFFER: u16 = 20745;
const ANSWER: u16 = 20746;
const IO: Duration = Duration::from_secs(10);
// Reserve half of the existing signature budget for each traffic class.
const PER_CLASS: usize = 64 / 2;

#[derive(Clone)]
pub struct Signer {
    keys: Keys,
    replies: broadcast::Sender<String>,
    peers: Arc<Mutex<VecDeque<Event>>>,
}
impl Signer {
    #[cfg(test)]
    pub(crate) fn for_test() -> Self {
        Self {
            keys: Keys::generate(),
            replies: broadcast::channel(1).0,
            peers: Default::default(),
        }
    }

    fn presence(&self) -> String {
        let event = EventBuilder::new(Kind::Custom(20744), "")
            .tag(Tag::hashtag(TOPIC))
            .finalize(&self.keys)
            .expect("local key");
        json!(["EVENT", event]).to_string()
    }
    fn remember(&self, event: Event) {
        let now = Timestamp::now().as_secs();
        if event.kind != Kind::Custom(20744)
            || event.pubkey == self.keys.public_key()
            || !event.content.is_empty()
            || event.tags.len() != 1
            || event
                .tags
                .first()
                .is_none_or(|t| t.as_slice() != ["t", TOPIC])
            || event.created_at.as_secs().abs_diff(now) > 30
            || event.verify().is_err()
        {
            return;
        }
        let mut peers = self.peers.lock().unwrap();
        peers.retain(|p| p.created_at.as_secs().abs_diff(now) <= 30);
        if let Some(old) = peers.iter_mut().find(|p| p.pubkey == event.pubkey) {
            if event.created_at > old.created_at {
                *old = event;
            }
        } else {
            peers.push_back(event);
        }
    }
    pub fn sample(&self, cursor: &mut Option<PublicKey>) -> Option<Vec<u8>> {
        let now = Timestamp::now().as_secs();
        let mut peers = self.peers.lock().unwrap();
        peers.retain(|p| p.created_at.as_secs().abs_diff(now) <= 30);
        // Concurrent readers can poll in lockstep. Resume each reader's own turn.
        if let Some(key) = *cursor
            && let Some(i) = peers.iter().position(|event| event.pubkey == key)
        {
            peers.rotate_left(i);
        }
        let n = peers.len().min(4);
        let sample = peers.iter().take(n).cloned().collect::<Vec<_>>();
        peers.rotate_left(n);
        *cursor = peers.front().map(|event| event.pubkey);
        drop(peers);
        serde_json::to_vec(&sample).ok()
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
        let payload =
            json!({"offer":offer.id.to_hex(),"sdp":sdp,"catalog":true,"presence":true,"routing":1,"routingCompact":1,"textSearch":1,"upp":1,"pieceSlots":1})
                .to_string();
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

async fn relay(
    url: &str,
    signer: &Signer,
    offers: &mpsc::Sender<String>,
    presence: &mpsc::Sender<Event>,
) -> Option<()> {
    let config = WebSocketConfig::default()
        .max_message_size(Some(32768))
        .max_frame_size(Some(32768));
    let (mut ws, _) = timeout(IO, connect_async_with_config(url, Some(config), false))
        .await
        .ok()?
        .ok()?;
    let mut replies = signer.replies.subscribe();
    let sub = json!(["REQ",TOPIC,{"kinds":[OFFER],"#p":[signer.keys.public_key().to_hex()]},{"kinds":[20744],"#t":[TOPIC]}]);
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
            reply = replies.recv() => match reply {
                Ok(reply) => reply,
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return None,
            },
            frame = ws.next() => {
                last = Instant::now();
                match frame?.ok()? {
                    Message::Text(text) => {
                        let prefix = text.trim_start().strip_prefix('[').unwrap_or_default().trim_start();
                        if prefix.starts_with("\"CLOSED\"") { return None }
                        if prefix.starts_with("\"EVENT\"") {
                            if text.len() <= 1024
                                && let Ok((action, sub, event)) =
                                    serde_json::from_str::<(String, String, Event)>(&text)
                                && action == "EVENT"
                                && sub == TOPIC
                                && event.kind == Kind::Custom(20744)
                            {
                                let _ = presence.try_send(event);
                            } else {
                                let _ = offers.try_send(text.to_string());
                            }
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

fn first_offer(seen: &mut HashMap<EventId, Instant>, id: EventId, now: Instant) -> bool {
    // The verification rate and replay lifetime bound memory, even under churn.
    seen.retain(|_, at| now.duration_since(*at) < Duration::from_secs(65));
    if seen.contains_key(&id) {
        return false;
    }
    seen.insert(id, now);
    true
}

// Leave the last 5% to existing transfers and other work. A fresh measurement
// on every admission lets the next offer through as soon as pressure clears.
fn fd_pressure(used: u64, limit: u64) -> bool {
    limit.saturating_sub(used) <= (limit / 20).max(1)
}

pub(crate) fn under_pressure() -> bool {
    let directory = if cfg!(target_os = "linux") {
        "/proc/self/fd"
    } else {
        "/dev/fd"
    };
    match std::fs::read_dir(directory) {
        Ok(fds) => {
            let mut limit = libc::rlimit {
                rlim_cur: 0,
                rlim_max: 0,
            };
            // SAFETY: getrlimit writes one rlimit into the supplied live object.
            if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } == 0
                && limit.rlim_cur != libc::RLIM_INFINITY
                // Enumerate only open descriptors, excluding the directory handle itself.
                && fd_pressure(fds.count().saturating_sub(1) as u64, limit.rlim_cur)
            {
                return true;
            }
        }
        Err(err) if matches!(err.raw_os_error(), Some(libc::EMFILE | libc::ENFILE)) => return true,
        // Missing procfs is not evidence of exhaustion. Still check memory.
        Err(_) => {}
    }
    memory_pressure()
}

#[cfg(any(target_os = "macos", test))]
fn darwin_pressure(level: u32) -> bool {
    // WARN can persist with ample memory. Only DISPATCH_MEMORYPRESSURE_CRITICAL blocks setup.
    level & 0x04 != 0
}

#[cfg(target_os = "macos")]
fn memory_pressure() -> bool {
    let mut level = 0_u32;
    let mut len = size_of_val(&level);
    // SAFETY: read-only sysctl with an exact-size output buffer and a C string literal.
    let result = unsafe {
        libc::sysctlbyname(
            c"kern.memorystatus_vm_pressure_level".as_ptr(),
            (&mut level as *mut u32).cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    result == 0 && len == size_of_val(&level) && darwin_pressure(level)
}

#[cfg(any(target_os = "linux", test))]
fn linux_pressure(info: &str, max: &str, current: &str, stat: &str) -> bool {
    let field = |text: &str, key: &str| -> Option<u64> {
        text.lines().find_map(|line| {
            line.strip_prefix(key)?
                .split_whitespace()
                .next()?
                .parse()
                .ok()
        })
    };
    if let (Some(total), Some(available)) = (field(info, "MemTotal:"), field(info, "MemAvailable:"))
        && available <= total / 20
    {
        return true;
    }
    // A container can run out of RAM while the host still has ample memory.
    // Exclude reclaimable file cache from the cgroup v2 working set.
    if let (Ok(limit), Ok(used)) = (max.trim().parse::<u64>(), current.trim().parse::<u64>()) {
        let cache = field(stat, "inactive_file ").unwrap_or_default();
        return limit.saturating_sub(used.saturating_sub(cache)) <= limit / 20;
    }
    false
}

#[cfg(target_os = "linux")]
fn memory_pressure() -> bool {
    let read = |path: &str| std::fs::read_to_string(path).unwrap_or_default();
    linux_pressure(
        &read("/proc/meminfo"),
        &read("/sys/fs/cgroup/memory.max"),
        &read("/sys/fs/cgroup/memory.current"),
        &read("/sys/fs/cgroup/memory.stat"),
    )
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
        peers: Default::default(),
        replies: broadcast::channel(32).0,
    };
    let (offers, mut rx) = mpsc::channel(PER_CLASS);
    let (presence, mut announcements) = mpsc::channel(PER_CLASS);
    for url in urls {
        let offers = offers.clone();
        let presence = presence.clone();
        let signer = signer.clone();
        tokio::spawn(async move {
            loop {
                relay(&url, &signer, &offers, &presence).await;
                time::sleep(Duration::from_secs(5)).await;
            }
        });
    }
    tokio::spawn(async move {
        let mut seen = HashMap::new();
        let mut active = HashSet::<PublicKey>::new();
        let mut sessions = tokio::task::JoinSet::new();
        let mut window = time::interval(Duration::from_secs(5));
        window.set_missed_tick_behavior(time::MissedTickBehavior::Skip);
        window.tick().await;
        let mut budget = PER_CLASS;
        let mut presence_budget = PER_CLASS;
        let workers = tokio::runtime::Handle::current().metrics().num_workers();
        let setup = Arc::new(Semaphore::new(workers));
        loop {
            let text = tokio::select! {
                _ = window.tick() => {
                    budget = PER_CLASS;
                    presence_budget = PER_CLASS;
                    continue
                }
                Some(done) = sessions.join_next(), if !sessions.is_empty() => {
                    if let Ok(key) = done { active.remove(&key); }
                    continue
                }
                Some(event) = announcements.recv(), if presence_budget > 0 => {
                    presence_budget -= 1;
                    signer.remember(event);
                    continue
                }
                Some(text) = rx.recv(), if budget > 0 => text,
            };
            budget -= 1;
            let Some(event) = signer.offer(&text) else {
                continue;
            };
            let key = event.pubkey;
            if !first_offer(&mut seen, event.id, Instant::now()) || active.contains(&key) {
                continue;
            }
            let Ok(sdp) = nip44::decrypt(signer.keys.secret_key(), &key, &event.content) else {
                continue;
            };
            active.insert(key);
            let host = host.clone();
            let signer = signer.clone();
            let setup = setup.clone();
            sessions.spawn(async move {
                // Queue only while the offer is useful. Never stall relay processing.
                if let Ok(Ok(permit)) = timeout(IO, setup.acquire_owned()).await
                    && matches!(tokio::task::spawn_blocking(under_pressure).await, Ok(false))
                    && event
                        .created_at
                        .as_secs()
                        .abs_diff(Timestamp::now().as_secs())
                        <= 30
                {
                    rtc::serve(host, signer, event, sdp, stun, permit).await;
                }
                key
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn admission_recovers_when_resource_pressure_clears() {
        assert!(fd_pressure(95, 100));
        assert!(!fd_pressure(94, 100));
        assert!(fd_pressure(31, 32));
        assert!(!fd_pressure(31, 1024));
        assert!(!darwin_pressure(2));
        assert!(darwin_pressure(4));
        assert!(!darwin_pressure(2));
        assert!(!darwin_pressure(1));
        let low = "MemTotal: 10000 kB\nMemAvailable: 500 kB\n";
        let recovered = "MemTotal: 10000 kB\nMemFree: 1 kB\nMemAvailable: 501 kB\n";
        assert!(linux_pressure(low, "max", "0", ""));
        assert!(!linux_pressure(recovered, "max", "0", ""));
        assert!(linux_pressure(
            recovered,
            "1000\n",
            "980\n",
            "inactive_file 10"
        ));
        assert!(!linux_pressure(
            recovered,
            "1000",
            "980",
            "inactive_file 80"
        ));
        assert!(!linux_pressure("", "", "", ""));
    }

    #[test]
    fn exchange_only_fresh_signed_presence() {
        let signer = Signer::for_test();
        let keys = Keys::generate();
        let make = |keys: &Keys, time, content: &'static str| {
            EventBuilder::new(Kind::Custom(20744), content)
                .tag(Tag::hashtag(TOPIC))
                .custom_created_at(time)
                .finalize(keys)
                .unwrap()
        };
        let now = Timestamp::now();
        signer.remember(make(&keys, Timestamp::from_secs(1), ""));
        signer.remember(make(&signer.keys, now, ""));
        signer.remember(make(&keys, now, "https://example.invalid"));
        let mut forged = make(&keys, now, "");
        forged.pubkey = Keys::generate().public_key();
        signer.remember(forged);
        assert_eq!(signer.sample(&mut None).unwrap(), b"[]");
        let event = make(&keys, now, "");
        signer.remember(event.clone());
        signer.remember(event.clone());
        assert_eq!(
            signer.sample(&mut None).unwrap(),
            serde_json::to_vec(&[event]).unwrap()
        );
        for _ in 0..35 {
            signer.remember(make(&Keys::generate(), now, ""));
        }
        let expected: HashSet<_> = signer
            .peers
            .lock()
            .unwrap()
            .iter()
            .map(|e| e.pubkey)
            .collect();
        assert_eq!(expected.len(), 36);
        let mut sampled = HashSet::new();
        let mut cursor = None;
        for _ in 0..expected.len() / 4 {
            // New arrivals must wait behind peers that have not had a turn.
            signer.remember(make(&Keys::generate(), now, ""));
            let bytes = signer.sample(&mut cursor).unwrap();
            assert!(bytes.len() <= 4096);
            let batch: Vec<Event> = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(batch.len(), 4);
            sampled.extend(batch.into_iter().map(|e| e.pubkey));
        }
        assert_eq!(sampled, expected);
        let mut readers = [None, None];
        let mut rounds = [HashSet::new(), HashSet::new()];
        let count = signer.peers.lock().unwrap().len();
        for _ in 0..count.div_ceil(4) {
            for (cursor, round) in readers.iter_mut().zip(&mut rounds) {
                let bytes = signer.sample(cursor).unwrap();
                let batch: Vec<Event> = serde_json::from_slice(&bytes).unwrap();
                round.extend(batch.into_iter().map(|e| e.pubkey));
            }
        }
        assert!(rounds.iter().all(|round| round.len() == count));
    }

    #[test]
    fn replay_window_does_not_reject_unrelated_offers_or_extend_on_replay() {
        let mut seen = HashMap::new();
        let start = Instant::now();
        for i in 0..=150 {
            assert!(first_offer(
                &mut seen,
                EventId::from_byte_array([i; 32]),
                start
            ));
        }
        let first = EventId::from_byte_array([0; 32]);
        assert!(!first_offer(
            &mut seen,
            first,
            start + Duration::from_secs(64)
        ));
        assert!(first_offer(
            &mut seen,
            first,
            start + Duration::from_secs(65)
        ));
        assert_eq!(seen.len(), 1);
    }
    #[test]
    fn only_accept_fresh_offers_signed_for_this_process() {
        let signer = Signer::for_test();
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
        let mut replies = signer.replies.subscribe();
        let request = signer.offer(&valid).unwrap();
        signer.answer(&request, "sdp").unwrap();
        let (_, answer): (String, Event) =
            serde_json::from_str(&replies.try_recv().unwrap()).unwrap();
        let body = nip44::decrypt(client.secret_key(), &key, &answer.content).unwrap();
        let data: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(
            data,
            json!({"offer":request.id.to_hex(),"sdp":"sdp","catalog":true,"presence":true,"routing":1,"routingCompact":1,"textSearch":1,"upp":1,"pieceSlots":1})
        );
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
