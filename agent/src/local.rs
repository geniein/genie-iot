use serde_json::{json, Value};
use std::{
    env,
    path::{Path, PathBuf},
    sync::mpsc::{sync_channel, SyncSender},
    thread,
    time::{Duration, Instant},
};

pub struct Dashboard {
    tx: SyncSender<Vec<u8>>,
    name: String,
    last: Option<Instant>,
}
impl Dashboard {
    pub fn start(root: &Path, renewed: &Path, standalone: bool) -> Option<Self> {
        let port = env::var("FLOW_LOCAL_PORT")
            .unwrap_or_else(|_| {
                if env::var_os("DEVICE_TOKEN_FILE").is_some() {
                    "3400"
                } else {
                    "0"
                }
                .to_owned()
            })
            .parse::<u16>()
            .ok()?;
        if port == 0 || !standalone {
            return None;
        }
        let (tx, rx) = sync_channel::<Vec<u8>>(1);
        let (root, renewed) = (root.to_owned(), renewed.to_owned());
        thread::spawn(move || {
            if let Err(e) = serve(port, root, renewed, rx) {
                eprintln!("로컬 진단 서버 {e}")
            }
        });
        Some(Self {
            tx,
            name: String::new(),
            last: None,
        })
    }
    pub fn report(&mut self, r: Value, cmd: Option<&Value>) {
        if let Some(c) = cmd {
            self.last = Some(Instant::now());
            if let Some(n) = c["deviceName"].as_str() {
                self.name = n.to_owned()
            }
        }
        let mut safe = json!({"name":self.name,"connected":cmd.is_some(),"last":self.last.map(|t|t.elapsed().as_secs())});
        for key in [
            "agent",
            "redVersion",
            "status",
            "port",
            "os",
            "arch",
            "cpu",
            "memory",
            "total",
            "disk",
            "agentUptime",
            "current",
            "restarts",
            "reconnects",
            "agentEvents",
            "logDropped",
            "logPending",
            "logWriteError",
            "stateError",
            "cpuHigh",
            "ramHigh",
            "diskLow",
            "probeCode",
            "watchdogMisses",
            "healthySeconds",
            "runtimePid",
            "processCpu",
            "processBytes",
            "runtimeLog",
        ] {
            safe[key] = r[key].clone();
        }
        let mut line = safe.to_string().into_bytes();
        line.push(b'\n');
        let _ = self.tx.try_send(line);
    }
}
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn reachable(h: &str, p: u16) -> bool {
    use std::net::{TcpStream, ToSocketAddrs};
    (h, p)
        .to_socket_addrs()
        .ok()
        .and_then(|mut a| a.next())
        .is_some_and(|a| TcpStream::connect_timeout(&a, Duration::from_millis(700)).is_ok())
}
fn serve(
    port: u16,
    root: PathBuf,
    renewed: PathBuf,
    rx: std::sync::mpsc::Receiver<Vec<u8>>,
) -> super::Result<()> {
    use p256::elliptic_curve::rand_core::{OsRng, RngCore};
    use tiny_http::{Header, Response, Server};
    let host = format!("127.0.0.1:{port}");
    let server = Server::http(&host).map_err(|e| e.to_string())?;
    let h = env::var("MQTT_HOST").unwrap_or("127.0.0.1".into());
    let mut r = json!({});
    let mut received = 0;
    let mut samples = std::collections::VecDeque::new();
    let mut apps = vec![];
    let mut changes = vec![];
    let mut probes = vec![];
    let mut checked = 0;
    loop {
        match rx.try_recv() {
            Ok(b) => {
                received = now();
                r = serde_json::from_slice(&b)?;
                let ram = r["total"]
                    .as_f64()
                    .filter(|n| *n > 0.)
                    .and_then(|n| r["memory"].as_f64().map(|m| m * 100. / n));
                samples.push_back(json!([received, r["cpu"], ram, r["disk"]]));
                while samples.len() > 300
                    || samples.front().is_some_and(|x| {
                        received.saturating_sub(x[0].as_u64().unwrap_or(0)) > 300000
                    })
                {
                    samples.pop_front();
                }
                let data: Value = std::fs::read(root.join("app-status.json"))
                    .ok()
                    .and_then(|b| serde_json::from_slice(&b).ok())
                    .unwrap_or_default();
                let mut next = vec![];
                for a in data["rows"].as_array().into_iter().flatten().take(8) {
                    let mut item = json!({"name":a["name"],"version":a["version"],"percent":a["percent"],"paused":a["paused"],"retries":a["retries"],"status":a["status"]});
                    if received.saturating_sub(data["at"].as_u64().unwrap_or(0)) > 45000 {
                        item["status"] = json!("unknown")
                    }
                    if !apps.iter().any(|x: &Value| {
                        ["name", "status", "version", "retries"]
                            .iter()
                            .all(|k| x[*k] == item[*k])
                    }) {
                        let mut change = item.clone();
                        change["time"] = json!(received);
                        changes.insert(0, change);
                        changes.truncate(64);
                    }
                    next.push(item);
                }
                apps = next;
            }
            Err(std::sync::mpsc::TryRecvError::Disconnected) => return Ok(()),
            _ => (),
        }
        let Some(req) = server.recv_timeout(Duration::from_millis(200))? else {
            continue;
        };
        let header = |s: &'static str| {
            req.headers()
                .iter()
                .find(|h| h.field.equiv(s))
                .map(|h| h.value.as_str())
        };
        if req.method() != &tiny_http::Method::Get
            || header("Host") != Some(host.as_str())
            || header("Origin").is_some_and(|o| o != format!("http://{host}"))
            || (matches!(header("Sec-Fetch-Site"), Some("cross-site" | "same-site"))
                && header("Sec-Fetch-Mode") != Some("navigate"))
        {
            let _ = req.respond(Response::empty(403));
            continue;
        }
        let nonce = format!("{:016x}{:016x}", OsRng.next_u64(), OsRng.next_u64());
        let (content, ty) = match req.url() {
            "/" => (
                include_str!("dashboard.html").replace("${nonce}", &nonce),
                "text/html",
            ),
            "/status" | "/diagnostics.json" => {
                if now().saturating_sub(checked) > 15000 && env::var_os("MQTT_HOST").is_some() {
                    checked = now();
                    probes.clear();
                    for (name, k, p) in [
                        ("MQTT TLS", "MQTT_TLS_PORT", 8883),
                        ("HTTPS", "EDITOR_TLS_PORT", 9443),
                    ] {
                        let p = super::control::port(k, p)?;
                        probes.push(json!({"name":name,"port":p,"reachable":reachable(&h,p)}));
                    }
                }
                let mut v = r.clone();
                v["stale"] = json!(now().saturating_sub(received) > 12000);
                v["connected"] = json!(r["connected"] == true && v["stale"] == false);
                v["received"] = json!(received);
                v["samples"] = json!(samples);
                v["probes"] = json!(probes);
                v["apps"] = json!(apps);
                v["appEvents"] = json!(changes);
                v["server"] = json!(h);
                let cert = if renewed.is_file() {
                    renewed.clone()
                } else {
                    env::var("DEVICE_CERT").unwrap_or_default().into()
                };
                v["certificate"] = json!(super::control::cert_expiry(&cert).ok());
                v["listening"] = json!(r["port"]
                    .as_u64()
                    .is_some_and(|p| reachable("127.0.0.1", p as u16)));
                (v.to_string(), "application/json")
            }
            _ => {
                let _ = req.respond(Response::empty(404));
                continue;
            }
        };
        let mut res = Response::from_data(content);
        for (k,v) in [("Content-Type",format!("{ty}; charset=utf-8")),("Cache-Control","no-store".into()),("X-Content-Type-Options","nosniff".into()),("Content-Security-Policy",format!("default-src 'none'; connect-src 'self'; frame-ancestors 'none'; style-src 'unsafe-inline'; script-src 'nonce-{nonce}'"))]{
 res.add_header(Header::from_bytes(k,v).unwrap())}
        if req.url() == "/diagnostics.json" {
            res.add_header(
                Header::from_bytes(
                    "Content-Disposition",
                    "attachment; filename=flow-agent-diagnostics.json",
                )
                .unwrap(),
            )
        }
        let _ = req.respond(res);
    }
}
