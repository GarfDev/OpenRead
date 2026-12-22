use crate::{http::Host, signaling::Signer};
use bytes::{BufMut, Bytes, BytesMut};
use nostr::prelude::Event;
use serde::Deserialize;
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::{OwnedSemaphorePermit, mpsc},
    time::{Instant, timeout},
};
use webrtc::{
    data_channel::{DataChannel, DataChannelEvent},
    peer_connection::{
        PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder,
        RTCIceGatheringState, RTCIceServer, RTCPeerConnectionState, RTCSessionDescription,
        SettingEngineBuilder,
    },
};

const LABEL: &str = "openread-rtc-v1";
const SETUP: Duration = Duration::from_secs(20);

struct Handler {
    gathered: mpsc::Sender<()>,
    channels: mpsc::Sender<Arc<dyn DataChannel>>,
    closed: mpsc::Sender<()>,
}
#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        if state == RTCIceGatheringState::Complete {
            let _ = self.gathered.try_send(());
        }
    }
    async fn on_data_channel(&self, channel: Arc<dyn DataChannel>) {
        if self.channels.try_send(channel).is_err() {
            let _ = self.closed.try_send(());
        }
    }
    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        if matches!(
            state,
            RTCPeerConnectionState::Failed
                | RTCPeerConnectionState::Closed
                | RTCPeerConnectionState::Disconnected
        ) {
            let _ = self.closed.try_send(());
        }
    }
}

fn description(sdp: &str) -> Option<RTCSessionDescription> {
    if sdp.len() > 12288
        || sdp.lines().filter(|l| l.starts_with("m=")).count() != 1
        || !sdp.lines().any(|l| {
            l.starts_with("m=application ") && l.ends_with(" UDP/DTLS/SCTP webrtc-datachannel")
        })
        || sdp
            .lines()
            .filter(|l| l.starts_with("a=candidate:"))
            .count()
            > 32
    {
        return None;
    }
    serde_json::from_value(serde_json::json!({"type":"offer","sdp":sdp})).ok()
}

fn host_settings() -> SettingEngineBuilder {
    SettingEngineBuilder::new()
        .with_sctp_max_receive_buffer_size(128 * 1024)
        // rtc 0.21.4 excludes the last stream ID. Leave ID 1 usable by a
        // reader in the DTLS server role while serving only one channel.
        .with_sctp_max_inbound_streams(3)
}

pub async fn serve(
    host: Host,
    signer: Signer,
    offer: Event,
    sdp: String,
    stun: bool,
    setup: OwnedSemaphorePermit,
) -> Option<()> {
    let desc = description(&sdp)?;
    let (gathered, mut ready) = mpsc::channel(1);
    let (channels, mut incoming) = mpsc::channel(1);
    let (closed, mut stop) = mpsc::channel(1);
    let mut config = RTCConfigurationBuilder::default();
    if stun {
        config = config.with_ice_servers(vec![RTCIceServer {
            urls: vec![
                "stun:stun.l.google.com:19302".into(),
                "stun:stun.cloudflare.com:3478".into(),
            ],
            ..Default::default()
        }]);
    }
    let pc = timeout(
        SETUP,
        PeerConnectionBuilder::new()
            .with_handler(Arc::new(Handler {
                gathered,
                channels,
                closed,
            }))
            .with_configuration(config.build())
            .with_setting_engine(host_settings().build())
            .with_data_channel_send_buffer_limit(512 * 1024)
            .with_udp_addrs(vec!["0.0.0.0:0"])
            .build(),
    )
    .await
    .ok()?
    .ok()?;
    let run = async {
        let channel = timeout(SETUP, async {
            pc.set_remote_description(desc).await.ok()?;
            let answer = pc.create_answer(None).await.ok()?;
            pc.set_local_description(answer).await.ok()?;
            ready.recv().await?;
            let local = pc.local_description().await?;
            signer.answer(&offer, &local.sdp)?;
            let channel = incoming.recv().await?;
            if channel.label().await.ok()? != LABEL {
                return None;
            }
            Some(channel)
        })
        .await
        .ok()??;
        // Established channels no longer compete with new handshakes.
        drop(setup);
        tokio::select! {
            _ = incoming.recv() => {},
            _ = respond(&host, &signer, channel.as_ref()) => {}
        }
        Some(())
    };
    tokio::select! {
        _ = stop.recv() => {},
        _ = run => {}
    }
    let _ = timeout(Duration::from_secs(3), pc.close()).await;
    Some(())
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Ping { seq: u32 },
    Routing { seq: u32 },
    Routing2 { seq: u32 },
    Presence { seq: u32 },
    Catalog { seq: u32, page: usize },
    Search { seq: u32, query: String },
    Lookup { seq: u32, query: String },
    Search2 { seq: u32, query: String },
    Manifest { seq: u32, id: String },
    Piece { seq: u32, id: String, index: usize },
}

async fn respond(host: &Host, signer: &Signer, channel: &dyn DataChannel) -> Option<()> {
    let mut next_sample = Instant::now();
    let mut cursor = None;
    let mut window = Instant::now();
    let (mut total, mut searches, mut manifests) = (0, 0, 0);
    loop {
        let msg = match timeout(Duration::from_secs(35), channel.poll())
            .await
            .ok()??
        {
            DataChannelEvent::OnOpen
            | DataChannelEvent::OnBufferedAmountLow
            | DataChannelEvent::OnBufferedAmountHigh => continue,
            DataChannelEvent::OnMessage(msg) => msg,
            _ => return None,
        };
        if window.elapsed() >= Duration::from_secs(1) {
            window = Instant::now();
            total = 0;
            searches = 0;
            manifests = 0;
        }
        total += 1;
        if total > 256 || msg.data.len() > 2048 {
            return None;
        }
        let request = serde_json::from_slice(&msg.data).ok()?;
        let text_search = matches!(request, Request::Search2 { .. } | Request::Lookup { .. });
        let (seq, data) = match request {
            Request::Presence { seq } => {
                let data = if Instant::now() >= next_sample {
                    next_sample = Instant::now() + Duration::from_secs(15);
                    signer.sample(&mut cursor)
                } else {
                    None
                };
                (seq, data.map(Bytes::from))
            }
            Request::Ping { seq } => (seq, Some(Bytes::from(host.revision().await))),
            Request::Routing { seq } => (seq, Some(Bytes::from(host.routing(false).await))),
            Request::Routing2 { seq } => (seq, Some(Bytes::from(host.routing(true).await))),
            Request::Catalog { seq, page } => (seq, host.rtc_page(page).await.map(Bytes::from)),
            Request::Search { seq, query }
            | Request::Search2 { seq, query }
            | Request::Lookup { seq, query } => {
                searches += 1;
                (
                    seq,
                    if searches <= 6 {
                        host.local_search(&query, text_search)
                            .await
                            .map(Bytes::from)
                    } else {
                        None
                    },
                )
            }
            Request::Manifest { seq, id } => {
                manifests += 1;
                if manifests > 8 {
                    return None;
                }
                (
                    seq,
                    host.books()
                        .await
                        .get(&id)
                        .and_then(|book| serde_json::to_vec(&book.manifest).ok())
                        .map(Bytes::from),
                )
            }
            Request::Piece { seq, id, index } => (seq, host.read_piece(&id, index).await.ok()),
        };
        timeout(Duration::from_secs(10), send(channel, seq, data.as_deref()))
            .await
            .ok()??;
    }
}

// The ordered channel carries one response at a time, even with pipelined requests.
async fn send(channel: &dyn DataChannel, seq: u32, data: Option<&[u8]>) -> Option<()> {
    let mut rest = data.unwrap_or_default();
    loop {
        let n = rest.len().min(16 * 1024 - 5);
        let mut frame = BytesMut::with_capacity(5 + n);
        frame.put_u32(seq);
        frame.put_u8(if data.is_none() {
            2
        } else {
            u8::from(n == rest.len())
        });
        frame.put_slice(&rest[..n]);
        channel.send(frame).await.ok()?;
        rest = &rest[n..];
        if rest.is_empty() {
            return Some(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn full_ice_reader_can_open_the_first_data_channel() {
        use rtc_ice::mdns::MulticastDnsMode;
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let peer = |settings: SettingEngineBuilder| async move {
            let (gathered, ready) = mpsc::channel(1);
            let (channels, incoming) = mpsc::channel(1);
            let (closed, _) = mpsc::channel(1);
            let pc = PeerConnectionBuilder::new()
                .with_udp_addrs(vec!["127.0.0.1:0"])
                .with_handler(Arc::new(Handler {
                    gathered,
                    channels,
                    closed,
                }))
                .with_setting_engine(
                    settings
                        .with_multicast_dns_mode(MulticastDnsMode::Disabled)
                        .build(),
                )
                .build()
                .await
                .unwrap();
            (pc, ready, incoming)
        };
        let (reader, mut offered, _) = peer(SettingEngineBuilder::new()).await;
        let (host, mut answered, mut incoming) = peer(host_settings()).await;
        let opened = timeout(Duration::from_secs(18), async {
            let dc = reader.create_data_channel(LABEL, None).await.unwrap();
            reader
                .set_local_description(reader.create_offer(None).await.unwrap())
                .await
                .unwrap();
            offered.recv().await.unwrap();
            host.set_remote_description(reader.local_description().await.unwrap())
                .await
                .unwrap();
            host.set_local_description(host.create_answer(None).await.unwrap())
                .await
                .unwrap();
            answered.recv().await.unwrap();
            reader
                .set_remote_description(host.local_description().await.unwrap())
                .await
                .unwrap();
            assert!(matches!(dc.poll().await, Some(DataChannelEvent::OnOpen)));
            let channel = incoming.recv().await.unwrap();
            assert_eq!(channel.label().await.unwrap(), LABEL);
            let dir = tempfile::tempdir().unwrap();
            std::fs::write(dir.path().join("scan.txt"), "Orchard").unwrap();
            std::fs::write(dir.path().join("openread.json"), r#"{"scan.txt":"Đảo"}"#).unwrap();
            let books = crate::library::scan(dir.path(), &Default::default(), None).unwrap();
            let catalog = Host::new(books, None).unwrap();
            let signer = Signer::for_test();
            let read = async {
                for (seq, op) in [(1u32, "search"), (2, "search2"), (3, "lookup")] {
                    let request = serde_json::json!({"op":op,"seq":seq,"query":"dao txt"});
                    dc.send_text(&request.to_string()).await.unwrap();
                    let msg = loop {
                        match dc.poll().await {
                            Some(DataChannelEvent::OnMessage(msg)) => break msg,
                            Some(
                                DataChannelEvent::OnBufferedAmountLow
                                | DataChannelEvent::OnBufferedAmountHigh,
                            ) => continue,
                            _ => panic!("missing search response"),
                        }
                    };
                    assert_eq!(&msg.data[..4], &seq.to_be_bytes());
                    assert_eq!(msg.data[4], 1);
                    let rows: Vec<serde_json::Value> =
                        serde_json::from_slice(&msg.data[5..]).unwrap();
                    if op == "search" {
                        assert!(rows.is_empty());
                    } else {
                        assert_eq!(rows.len(), 1);
                        assert_eq!(rows[0]["title"], "Đảo");
                    }
                }
            };
            tokio::select! {
                _ = respond(&catalog,&signer,channel.as_ref()) => panic!("host disconnected"),
                _ = read => {}
            }
        })
        .await;
        reader.close().await.unwrap();
        host.close().await.unwrap();
        opened.expect("full ICE did not open the in-band data channel");
    }

    #[test]
    fn text_search_requires_the_new_operation_and_exact_fields() {
        assert!(
            matches!(serde_json::from_str::<Request>(r#"{"op":"search2","seq":8,"query":"hoc vi"}"#),
            Ok(Request::Search2{seq:8,query}) if query == "hoc vi")
        );
        assert!(matches!(
            serde_json::from_str::<Request>(r#"{"op":"search","seq":8,"query":"hoc vi"}"#),
            Ok(Request::Search { .. })
        ));
        assert!(
            serde_json::from_str::<Request>(r#"{"op":"search2","seq":8,"query":"hoc","sql":"x"}"#)
                .is_err()
        );
    }

    #[test]
    fn routing_is_an_optional_separate_request() {
        assert!(matches!(
            serde_json::from_str::<Request>(r#"{"op":"routing","seq":7}"#),
            Ok(Request::Routing { seq: 7 })
        ));
        assert!(matches!(
            serde_json::from_str::<Request>(r#"{"op":"routing2","seq":9}"#),
            Ok(Request::Routing2 { seq: 9 })
        ));
        assert!(
            serde_json::from_str::<Request>(r#"{"op":"routing2","seq":9,"query":"abc"}"#).is_err()
        );
        assert!(
            serde_json::from_str::<Request>(r#"{"op":"routing","seq":7,"query":"abc"}"#).is_err()
        );
        assert!(matches!(
            serde_json::from_str::<Request>(r#"{"op":"ping","seq":8}"#),
            Ok(Request::Ping { seq: 8 })
        ));
    }

    #[test]
    fn only_one_application_section_and_bounded_candidates() {
        let app = "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
        assert!(description(app).is_some());
        assert!(description(&app.repeat(2)).is_none());
        assert!(description(&format!("{app}m=video 9 RTP/AVP 0")).is_none());
        assert!(description(&format!("{app}{}", "a=candidate:1\r\n".repeat(33))).is_none());
    }
}
