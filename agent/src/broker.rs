use rumqttc::{Client, ConnectionError, Event, Incoming, MqttOptions, QoS, Transport};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::{
    atomic::{AtomicU8, Ordering},
    Arc,
};
use std::{
    env,
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};
pub struct Broker {
    client: Client,
    rx: Receiver<Value>,
    topic: String,
    seq: u64,
    status: Arc<AtomicU8>,
}
impl Broker {
    pub fn retire(&self) {
        self.status.store(3, Ordering::Release);
        let _ = self.client.try_disconnect();
    }
    pub fn new(key: &str, port: u16, renewed: &std::path::Path) -> super::Result<Self> {
        let topic = format!("{:x}", Sha256::digest(key.as_bytes()))[..22].to_string();
        let remote = env::var("MQTT_HOST").ok();
        let mut options = MqttOptions::new(
            &topic,
            remote.clone().unwrap_or("127.0.0.1".into()),
            if remote.is_some() {
                env::var("MQTT_TLS_PORT").unwrap_or("8883".into()).parse()?
            } else {
                port.checked_add(100).ok_or("PORT")?
            },
        );
        if remote.is_some() {
            options.set_transport(if let Ok(ca) = env::var("MQTT_CA") {
                let identity = match (env::var("DEVICE_CERT"), env::var("DEVICE_KEY")) {
                    (Ok(cert), Ok(key)) => Some((
                        if renewed.is_file() {
                            std::fs::read(renewed)?
                        } else {
                            std::fs::read(cert)?
                        },
                        std::fs::read(key)?,
                    )),
                    (Err(_), Err(_)) => None,
                    _ => return Err("DEVICE_CERT and DEVICE_KEY required".into()),
                };
                Transport::tls(std::fs::read(ca)?, identity, None)
            } else {
                Transport::tls_with_default_config()
            });
        }
        options
            .set_credentials("device", key)
            .set_max_packet_size(4000000, 4000000)
            .set_keep_alive(Duration::from_secs(15));
        let (client, mut conn) = Client::new(options, 8);
        let sub = client.clone();
        let name = format!("{topic}/desired");
        let (tx, rx) = mpsc::sync_channel(8);
        let (ready, waiting) = mpsc::sync_channel(1);
        let status = Arc::new(AtomicU8::new(0));
        let state = status.clone();
        thread::spawn(move || {
            let mut backoff = 1;
            for evt in conn.iter() {
                if state.load(Ordering::Acquire) == 3 {
                    break;
                }
                match evt {
                    Ok(Event::Incoming(Incoming::SubAck(_))) => {
                        state.store(1, Ordering::Release);
                        backoff = 1;
                        let _ = ready.try_send(());
                    }
                    Ok(Event::Incoming(Incoming::ConnAck(_))) => {
                        let _ = sub.try_subscribe(&name, QoS::AtMostOnce);
                    }
                    Ok(Event::Incoming(Incoming::Publish(p))) if p.topic == name => {
                        if let Ok(v) = serde_json::from_slice(&p.payload) {
                            let _ = tx.try_send(v);
                        }
                    }
                    Err(e) => {
                        if matches!(e, ConnectionError::ConnectionRefused(_)) {
                            state.store(2, Ordering::Release);
                            let _ = ready.try_send(());
                        } else if state.load(Ordering::Acquire) != 2 {
                            state.store(0, Ordering::Release);
                        }
                        eprintln!("MQTT: {e}, retry in {backoff}s");
                        thread::sleep(Duration::from_secs(backoff));
                        backoff = (backoff * 2).min(30);
                    }
                    _ => {}
                }
            }
        });
        let _ = waiting.recv_timeout(Duration::from_secs(3));
        Ok(Self {
            client,
            rx,
            topic,
            seq: 0,
            status,
        })
    }
    pub fn denied(&self) -> bool {
        self.status.load(Ordering::Acquire) == 2
    }
    pub fn sync(&mut self, report: Value) -> super::Result<Value> {
        if self.status.load(Ordering::Acquire) != 1 {
            return Err("MQTT unavailable".into());
        }
        self.seq += 1;
        self.client.try_publish(
            format!("{}/report", self.topic),
            QoS::AtMostOnce,
            false,
            serde_json::to_vec(&json!({"seq":self.seq,"report":report}))?,
        )?;
        let start = Instant::now();
        loop {
            let v = self
                .rx
                .recv_timeout(Duration::from_secs(3).saturating_sub(start.elapsed()))?;
            if v["seq"] == self.seq {
                return Ok(v);
            }
        }
    }
}
