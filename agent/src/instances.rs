use super::{
    broker, env, fs, json, state, thread, Arc, AtomicBool, Duration, Ordering, Result, System,
    Value,
};
use std::{
    collections::HashSet,
    net::{Ipv4Addr, SocketAddr, TcpStream},
    path::{Path, PathBuf},
};

pub struct Slot {
    pub key: String,
    pub port: u16,
    pub id: String,
    pub monitor: bool,
    pub home: Option<PathBuf>,
}

pub fn version(home: &Path) -> Result<String> {
    let file = home.join("package.json");
    if !home.join("red.js").is_file() || file.metadata()?.len() > 1024 * 1024 {
        return Err("런타임 경로를 확인하세요".into());
    }
    let p: Value = serde_json::from_slice(&fs::read(file)?)?;
    if p["name"] != "node-red" {
        return Err("Node-RED 패키지가 아닙니다".into());
    }
    Ok(p["version"].as_str().ok_or("version")?.to_owned())
}

pub fn entry() -> Result<PathBuf> {
    let home = if let Some(p) = super::bootstrap::home()? {
        p
    } else if let Some(p) = env::var_os("NODE_RED_HOME") {
        PathBuf::from(p)
    } else if Path::new("agent/runtime/node_modules/node-red").exists() {
        PathBuf::from("agent/runtime/node_modules/node-red")
    } else {
        PathBuf::from("node_modules/node-red")
    };
    let current = version(&home).map_err(|_| {
        "Node-RED 설치 경로를 확인하세요. npm run runtime:install 또는 NODE_RED_HOME"
    })?;
    if let Ok(expected) = env::var("NODE_RED_EXPECTED_VERSION") {
        if expected != current {
            return Err("승인한 Node-RED 버전과 다릅니다".into());
        }
    }
    Ok(home.join("red.js").canonicalize()?)
}
pub fn discover() -> Result<()> {
    let mut roots = vec![
        PathBuf::from("agent/runtime/node_modules/node-red"),
        PathBuf::from("node_modules/node-red"),
    ];
    if let Some(home) = env::var_os("NODE_RED_HOME") {
        roots.push(home.into())
    }
    if let Some(paths) = env::var_os("PATH") {
        for bin in env::split_paths(&paths) {
            roots.push(bin.join("../lib/node_modules/node-red"));
            roots.push(bin.join("node_modules/node-red"));
            if let Ok(file) = bin.join("node-red").canonicalize() {
                if let Some(parent) = file.parent() {
                    roots.push(parent.to_owned())
                }
            }
        }
    }
    let mut sys = System::new();
    sys.refresh_processes_specifics(
        sysinfo::ProcessesToUpdate::All,
        true,
        sysinfo::ProcessRefreshKind::nothing().with_cmd(sysinfo::UpdateKind::Always),
    );
    let mut processes = vec![];
    for (pid, process) in sys.processes() {
        let args = process.cmd();
        let script = args
            .iter()
            .map(Path::new)
            .find(|p| p.ends_with("node-red/red.js"));
        if script.is_none()
            && process.name() != "node-red"
            && args.first().is_none_or(|v| v != "node-red")
        {
            continue;
        }
        if let Some(parent) = script.and_then(|s| s.parent()).filter(|p| p.is_absolute()) {
            roots.push(parent.to_owned())
        }
        let port = args
            .windows(2)
            .find(|v| v[0] == "--port" || v[0] == "-p")
            .and_then(|v| v[1].to_str()?.parse::<u16>().ok());
        #[cfg(unix)]
        let port = port.or_else(|| {
            let output = std::process::Command::new("lsof")
                .args([
                    "-nP",
                    "-a",
                    "-p",
                    &pid.as_u32().to_string(),
                    "-iTCP",
                    "-sTCP:LISTEN",
                    "-Fn",
                ])
                .output()
                .ok()?;
            let ports = String::from_utf8(output.stdout)
                .ok()?
                .lines()
                .filter_map(|line| {
                    line.strip_prefix('n')?
                        .rsplit_once(':')?
                        .1
                        .parse::<u16>()
                        .ok()
                })
                .collect::<HashSet<_>>();
            if ports.len() == 1 {
                ports.into_iter().next()
            } else {
                None
            }
        });
        processes.push(json!({"pid":pid.as_u32(),"port":port}));
    }
    let mut seen = HashSet::new();
    let mut installs = vec![];
    for path in roots {
        if let Ok(p) = path.canonicalize() {
            if seen.insert(p.clone()) {
                if let Ok(v) = version(&p) {
                    installs.push(json!({"home":p,"version":v}))
                }
            }
        }
    }
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({"installations":installs,"processes":processes}))?
    );
    Ok(())
}

fn slots(data: Value) -> Result<Vec<Slot>> {
    if data["format"] != "flow-instances-v1" {
        return Err("잘못된 인스턴스 설정".into());
    }
    let rows = data["instances"].as_array().ok_or("instances")?;
    if !(1..=32).contains(&rows.len()) {
        return Err("인스턴스는 1~32개만 등록할 수 있습니다".into());
    }
    let mut ports = HashSet::new();
    let mut keys = HashSet::new();
    let mut ids = HashSet::new();
    let mut output = vec![];
    for item in rows {
        let key = item["token"].as_str().ok_or("token")?;
        let id = item["id"].as_str().ok_or("id")?;
        let port = u16::try_from(item["port"].as_u64().ok_or("port")?)?;
        if port < 1024
            || !ports.insert(port)
            || key.len() != 48
            || !key.bytes().all(|x| x.is_ascii_hexdigit())
            || !keys.insert(&key[..16])
            || id.len() != 48
            || !id.bytes().all(|x| x.is_ascii_hexdigit())
            || !ids.insert(id)
        {
            return Err("포트, 인스턴스 ID 또는 키가 유효하지 않거나 중복됩니다".into());
        }
        let monitor = match item["mode"].as_str() {
            Some("monitor") => true,
            Some("managed") => false,
            _ => return Err("mode".into()),
        };
        let home = item["runtimeHome"].as_str().map(PathBuf::from);
        if let Some(ref path) = home {
            if !monitor {
                return Err("runtimeHome은 관찰 전용입니다".into());
            }
            version(path)?;
        }
        output.push(Slot {
            key: key.into(),
            port,
            id: id.into(),
            monitor,
            home,
        })
    }
    Ok(output)
}

fn observe(slot: Slot, done: Arc<AtomicBool>) -> Result<()> {
    let control = env::var("PORT").unwrap_or_else(|_| "3100".into()).parse()?;
    let mut client = broker::Broker::new(&slot.key, control, Path::new(""))?;
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, slot.port));
    let v = slot.home.as_deref().and_then(|p| version(p).ok());
    while !done.load(Ordering::SeqCst) && !client.denied() {
        let open = TcpStream::connect_timeout(&address, Duration::from_millis(500)).is_ok();
        let _=client.sync(json!({"status":if open{"TCP 응답"}else{"TCP 미응답"},"monitorOnly":true,"port":slot.port,"instanceId":slot.id,"agent":env!("CARGO_PKG_VERSION"),"redVersion":v,"hostName":System::host_name()}));
        thread::sleep(Duration::from_millis(1100))
    }
    client.retire();
    Ok(())
}
pub fn multi(file: &str, done: Arc<AtomicBool>) -> Result<()> {
    if env::var_os("AGENT_UPDATE_STATUS").is_some()
        || env::var_os("DEVICE_CERT").is_some()
        || env::var_os("DEVICE_KEY").is_some()
    {
        return Err("다중 인스턴스는 개별 인증서와 자동 업데이트를 지원하지 않습니다".into());
    }
    let rows = slots(serde_json::from_slice(&fs::read(file)?)?)?;
    let mut handles = vec![];
    let mut locks = vec![];
    let base = env::current_dir()?.join(env::var("STATE").unwrap_or_else(|_| ".state".into()));
    for slot in &rows {
        if !slot.monitor {
            if !super::runtime::docker() {
                entry()?;
            }
            if TcpStream::connect_timeout(
                &SocketAddr::from((Ipv4Addr::LOCALHOST, slot.port)),
                Duration::from_millis(300),
            )
            .is_ok()
            {
                return Err(format!(
                    "포트 {} 사용 중 · 기존 설치는 관찰 전용으로 등록하세요",
                    slot.port
                )
                .into());
            }
            locks.push(state::lock(&base.join(&slot.key[..16]))?)
        }
    }
    let equipment = super::field::start();
    for slot in rows {
        let stop = done.clone();
        let eq = equipment.clone();
        handles.push(thread::spawn(move || {
            let port = slot.port;
            let res = if slot.monitor {
                observe(slot, stop)
            } else {
                super::serve(slot.key, port, stop, eq, Some(slot.id))
            };
            if let Err(e) = res {
                eprintln!("인스턴스 {port} 오류: {e}");
                return false;
            }
            true
        }))
    }
    let mut ok = true;
    for h in handles {
        ok &= h.join().unwrap_or(false)
    }
    if !ok {
        return Err("인스턴스 실행 오류".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn slot_boundaries() {
        let item = json!({"id":"b".repeat(48),"mode":"monitor","token":"a".repeat(48),"port":1880});
        let parse = |rows: Value| slots(json!({"format":"flow-instances-v1","instances":rows}));
        assert!(parse(json!([item])).unwrap()[0].monitor);
        assert!(parse(json!([item, item])).is_err());
        assert!(parse(json!([])).is_err());
        for (name, bad) in [
            ("mode", json!("unknown")),
            ("token", json!("abc")),
            ("port", json!(0)),
            ("port", json!(65536)),
        ] {
            let mut row = item.clone();
            row[name] = bad;
            assert!(parse(json!([row])).is_err());
        }
    }
}
