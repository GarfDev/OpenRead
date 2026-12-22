// Transport adapter for the Node example. SDP and frames travel only over private pipes.
use rtc_ice::mdns::MulticastDnsMode;
use std::{io, sync::Arc, time::Duration};
use tokio::sync::mpsc;
use webrtc::{
    data_channel::DataChannelEvent,
    peer_connection::{
        PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCIceGatheringState,
        SettingEngineBuilder,
    },
};

struct Gather(mpsc::Sender<()>);

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Gather {
    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        if state == RTCIceGatheringState::Complete {
            let _ = self.0.try_send(());
        }
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let (ready, mut ice) = mpsc::channel(1);
    let pc = PeerConnectionBuilder::new()
        .with_handler(Arc::new(Gather(ready)))
        .with_udp_addrs(vec!["127.0.0.1:0"])
        .with_setting_engine(
            SettingEngineBuilder::new()
                .with_multicast_dns_mode(MulticastDnsMode::Disabled)
                .build(),
        )
        .build()
        .await?;
    let channel = pc.create_data_channel("openread-rtc-v1", None).await?;
    pc.set_local_description(pc.create_offer(None).await?)
        .await?;
    ice.recv().await.ok_or("ICE failed")?;
    let offer = pc.local_description().await.ok_or("No offer")?;
    println!("{}", serde_json::to_string(&offer.sdp)?);

    let (tx, mut input) = mpsc::channel(1);
    std::thread::spawn(move || {
        for line in io::stdin().lines().map_while(Result::ok) {
            if tx.blocking_send(line).is_err() {
                break;
            }
        }
    });
    let answer = input.recv().await.ok_or("Missing answer")?;
    pc.set_remote_description(serde_json::from_str(&answer)?)
        .await?;
    loop {
        tokio::select! {
            line = input.recv() => match line {
                Some(text) => { channel.send_text(&text).await?; }
                None => break,
            },
            event = channel.poll() => match event {
                Some(DataChannelEvent::OnOpen) => println!("true"),
                Some(DataChannelEvent::OnMessage(data)) =>
                    println!("{}", serde_json::to_string(&data.data[..])?),
                Some(DataChannelEvent::OnBufferedAmountLow | DataChannelEvent::OnBufferedAmountHigh) => {}
                _ => break,
            }
        }
    }
    pc.close().await?;
    Ok(())
}

#[tokio::main]
async fn main() {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    if !matches!(
        tokio::time::timeout(Duration::from_secs(60), run()).await,
        Ok(Ok(()))
    ) {
        eprintln!("Loopback transport failed");
        std::process::exit(1);
    }
}
