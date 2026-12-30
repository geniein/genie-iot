use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{collections::HashMap, net::TcpStream, sync::mpsc};
use tungstenite::{client::IntoClientRequest, Connector, Message};
fn tls() -> Result<Connector> {
    let mut roots = rustls::RootCertStore::empty();
    let certs = |k: &str| -> Result<Vec<_>> {
        Ok(
            rustls_pemfile::certs(&mut BufReader::new(fs::File::open(env::var(k)?)?))
                .collect::<std::io::Result<Vec<_>>>()?,
        )
    };
    for c in certs("MQTT_CA")? {
        roots.add(c)?
    }
    // Use the same TLS provider as the locked MQTT and HTTP clients.
    #[allow(deprecated)]
    let cfg = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()?
    .with_root_certificates(roots);
    let cfg = if env::var_os("DEVICE_CERT").is_some() {
        let key = rustls_pemfile::private_key(&mut BufReader::new(fs::File::open(env::var(
            "DEVICE_KEY",
        )?)?))?
        .ok_or("key")?;
        cfg.with_client_auth_cert(certs("DEVICE_CERT")?, key)?
    } else {
        cfg.with_no_client_auth()
    };
    Ok(Connector::Rustls(Arc::new(cfg)))
}
fn idle(e: &tungstenite::Error) -> bool {
    matches!(e,tungstenite::Error::Io(e) if matches!(e.kind(),std::io::ErrorKind::WouldBlock|std::io::ErrorKind::TimedOut))
}
fn local(port: u16, m: &Value) -> Result<reqwest::Url> {
    let path = m["path"].as_str().ok_or("path")?;
    if !path.starts_with("/editor/") || path.contains('\\') {
        return Err("path".into());
    }
    let u = reqwest::Url::parse(&format!("http://127.0.0.1:{port}{path}"))?;
    if !u.path().starts_with("/editor/") {
        return Err("path".into());
    }
    Ok(u)
}
fn http(client: &reqwest::blocking::Client, port: u16, m: &Value) -> Result<Value> {
    let method = m["method"].as_str().ok_or("method")?.parse()?;
    let mut r = client.request(method, local(port, m)?);
    for (k, v) in m["headers"].as_object().into_iter().flatten() {
        if matches!(
            k.as_str(),
            "authorization"
                | "accept"
                | "content-type"
                | "node-red-api-version"
                | "node-red-deployment-type"
                | "node-red-audit"
                | "accept-language"
        ) {
            r = r.header(k, v.as_str().ok_or("header")?);
        }
    }
    if let Some(b) = m["body"].as_str() {
        r = r.body(STANDARD.decode(b)?)
    }
    let res = r.send()?;
    let status = res.status().as_u16();
    let ty = res
        .headers()
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        .map(str::to_owned);
    let mut b = vec![];
    res.take(12500001).read_to_end(&mut b)?;
    if b.len() > 12500000 {
        return Err("size".into());
    }
    Ok(json!({"id":m["id"],"status":status,"type":ty,"body":STANDARD.encode(b)}))
}
fn peer(
    port: u16,
    id: &str,
    m: &Value,
    rx: mpsc::Receiver<String>,
    tx: &mpsc::SyncSender<Value>,
) -> Result<()> {
    let mut u = local(port, m)?;
    if u.path() != "/editor/comms" {
        return Err("path".into());
    }
    u.set_scheme("ws").map_err(|_| "scheme")?;
    let tcp = TcpStream::connect(("127.0.0.1", port))?;
    tcp.set_read_timeout(Some(Duration::from_secs(10)))?;
    tcp.set_write_timeout(Some(Duration::from_secs(10)))?;
    let (mut sock, _) = tungstenite::client(u.as_str(), tcp)?;
    sock.get_mut()
        .set_read_timeout(Some(Duration::from_millis(40)))?;
    loop {
        match rx.try_recv() {
            Ok(s) => sock.send(Message::Text(s.into()))?,
            Err(mpsc::TryRecvError::Disconnected) => return Ok(()),
            _ => (),
        }
        match sock.read() {
            Ok(Message::Text(s)) => tx.send(json!({"id":id,"text":s.as_str()}))?,
            Ok(Message::Close(_)) => return Ok(()),
            Ok(_) => (),
            Err(e) if idle(&e) => (),
            Err(e) => return Err(e.into()),
        }
    }
}
pub fn run() -> Result<()> {
    thread::spawn(|| {
        let _ = std::io::stdin().read(&mut [0]);
        std::process::exit(0);
    });
    let port = control::port("RED_PORT", 1880)?;
    let (scheme, h, p, config) = if let Ok(host) = env::var("MQTT_HOST") {
        (
            "wss",
            host,
            control::port("EDITOR_TLS_PORT", 9443)?,
            Some(tls()?),
        )
    } else {
        ("ws", "127.0.0.1".into(), control::port("PORT", 3100)?, None)
    };
    let mut req = format!("{scheme}://{h}:{p}/agent-editor").into_client_request()?;
    req.headers_mut().insert(
        "Authorization",
        format!("Bearer {}", env::var("DEVICE_TOKEN")?).parse()?,
    );
    let stream = TcpStream::connect((h.as_str(), p))?;
    stream.set_nodelay(true)?;
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    stream.set_write_timeout(Some(Duration::from_secs(10)))?;
    let ctl = stream.try_clone()?;
    let (mut ws, _) = tungstenite::client_tls_with_config(
        req,
        stream,
        Some(tungstenite::protocol::WebSocketConfig::default().max_message_size(Some(8000000))),
        config,
    )?;
    ctl.set_read_timeout(Some(Duration::from_millis(20)))?;
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(20))
        .build()?;
    let (tx, rx) = mpsc::sync_channel::<Value>(32);
    let mut peers = HashMap::<String, mpsc::SyncSender<String>>::new();
    let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    loop {
        while let Ok(reply) = rx.try_recv() {
            if reply["closed"] == true {
                peers.remove(reply["id"].as_str().unwrap_or(""));
            }
            ws.send(Message::Text(reply.to_string().into()))?;
        }
        let msg = match ws.read() {
            Ok(Message::Text(s)) => s,
            Ok(Message::Close(_)) => return Ok(()),
            Ok(_) => continue,
            Err(e) if idle(&e) => continue,
            Err(e) => return Err(e.into()),
        };
        let m: Value = serde_json::from_str(&msg)?;
        let id = m["id"].as_str().ok_or("id")?.to_string();
        let tx = tx.clone();
        match m["kind"].as_str() {
            Some("close") => {
                peers.remove(&id);
            }
            Some("frame") => {
                if let Some(s) = peers.get(&id) {
                    s.try_send(m["text"].as_str().ok_or("frame")?.into())?
                }
            }
            Some("ws") if peers.len() < 16 => {
                let (send, recv) = mpsc::sync_channel(64);
                peers.insert(id.clone(), send);
                thread::spawn(move || {
                    let _ = peer(port, &id, &m, recv, &tx);
                    let _ = tx.send(json!({"id":id,"closed":true}));
                });
            }
            None if count.load(Ordering::Relaxed) < 32 => {
                let client = client.clone();
                let count = count.clone();
                count.fetch_add(1, Ordering::Relaxed);
                thread::spawn(move || {
                    let reply = http(&client, port, &m)
                        .unwrap_or_else(|_| json!({"id":id,"status":502,"closed":true}));
                    let _ = tx.send(reply);
                    count.fetch_sub(1, Ordering::Relaxed);
                });
            }
            _ => ws.send(Message::Text(
                json!({"id":id,"closed":true,"status":503})
                    .to_string()
                    .into(),
            ))?,
        }
    }
}
