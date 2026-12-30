use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use ed25519_dalek::{pkcs8::DecodePublicKey, Signature, VerifyingKey};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    sync::mpsc,
};
use wait_timeout::ChildExt;
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn version(v: &str) -> Result<[u32; 3]> {
    let mut nums = [0; 3];
    let mut parts = v.split('.');
    for n in &mut nums {
        let p = parts.next().ok_or("version")?;
        *n = p.parse()?;
        if *n >= 1000000 || n.to_string() != p {
            return Err("version".into());
        }
    }
    if parts.next().is_some() {
        return Err("version".into());
    }
    Ok(nums)
}
pub fn platform() -> (&'static str, &'static str) {
    (
        match env::consts::OS {
            "macos" => "darwin",
            "windows" => "win32",
            s => s,
        },
        match env::consts::ARCH {
            "x86_64" => "x64",
            "aarch64" => "arm64",
            s => s,
        },
    )
}
struct Manager {
    home: PathBuf,
    source: String,
    key: VerifyingKey,
    state: Value,
}
impl Manager {
    fn save(&mut self, v: Value) -> Result<()> {
        let mut s = self.state.clone();
        s.as_object_mut()
            .ok_or("status")?
            .extend(v.as_object().unwrap().clone());
        state::replace(&self.home, "status.json", &serde_json::to_vec(&s)?)?;
        self.state = s;
        Ok(())
    }
    fn get(&self, v: &str, name: &str, max: u64) -> Result<Vec<u8>> {
        let (os, arch) = platform();
        let rel = format!("{os}-{arch}/{v}/{name}");
        let mut b = vec![];
        if Path::new(&self.source).is_absolute() {
            fs::File::open(Path::new(&self.source).join(rel))?
                .take(max + 1)
                .read_to_end(&mut b)?;
        } else {
            reqwest::blocking::Client::builder()
                .https_only(true)
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(60))
                .build()?
                .get(format!("{}/{}", self.source.trim_end_matches('/'), rel))
                .send()?
                .error_for_status()?
                .take(max + 1)
                .read_to_end(&mut b)?;
        }
        if b.len() as u64 > max {
            return Err("size".into());
        }
        Ok(b)
    }
    fn verify(&self, bytes: &[u8], v: &str, install: bool) -> Result<Value> {
        let e: Value = serde_json::from_slice(bytes)?;
        let p = STANDARD.decode(e["payload"].as_str().ok_or("payload")?)?;
        self.key.verify_strict(
            &p,
            &Signature::from_slice(&STANDARD.decode(e["signature"].as_str().ok_or("signature")?)?)?,
        )?;
        let m: Value = serde_json::from_slice(&p)?;
        let (os, arch) = platform();
        if m["format"] != 1
            || m["component"] != "flow-agent"
            || m["version"] != v
            || m["platform"] != os
            || m["arch"] != arch
            || !(1..=134217728).contains(&m["size"].as_u64().unwrap_or(0))
            || m["expires"].as_u64().is_none_or(|t| install && t < now())
        {
            return Err("manifest".into());
        }
        Ok(m)
    }
    fn binary(&self) -> Result<PathBuf> {
        let Some(v) = self.state["active"].as_str() else {
            return Ok(env::var_os("AGENT_BINARY")
                .map(PathBuf::from)
                .unwrap_or(env::current_exe()?));
        };
        version(v)?;
        let m = self.verify(&fs::read(self.home.join(format!("{v}.json")))?, v, false)?;
        let f = self.home.join(format!("{v}{}", env::consts::EXE_SUFFIX));
        if m["sha256"] != format!("{:x}", Sha256::digest(fs::read(&f)?)) {
            return Err("integrity".into());
        }
        Ok(f)
    }
    fn install(&mut self, j: &Value, current: &str) -> Result<()> {
        let v = j["version"].as_str().ok_or("version")?;
        self.save(json!({"id":j["id"],"version":v,"state":"downloading","finished":null}))?;
        if version(v)? <= version(current)? {
            return Err("version".into());
        }
        let envelope = self.get(v, "release.json", 16384)?;
        let m = self.verify(&envelope, v, true)?;
        let size = m["size"].as_u64().unwrap();
        if (!j["sha256"].is_null() && j["sha256"] != m["sha256"])
            || fs2::available_space(&self.home)? < size * 2
        {
            return Err("target".into());
        }
        let b = self.get(v, "flow-agent", size)?;
        if b.len() as u64 != size || m["sha256"] != format!("{:x}", Sha256::digest(&b)) {
            return Err("integrity".into());
        }
        let name = format!("{v}{}", env::consts::EXE_SUFFIX);
        state::replace(&self.home, &name, &b)?;
        state::replace(&self.home, &format!("{v}.json"), &envelope)?;
        let f = self.home.join(name);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&f, fs::Permissions::from_mode(0o700))?;
        }
        let mut check = Command::new(f)
            .arg("--version")
            .env_clear()
            .stdout(Stdio::piped())
            .spawn()?;
        if check.wait_timeout(Duration::from_secs(5))?.is_none() {
            let _ = check.kill();
            check.wait()?;
            return Err("timeout".into());
        }
        let out = check.wait_with_output()?;
        if !out.status.success()
            || String::from_utf8(out.stdout)?.trim() != format!("flow-agent {v}")
            || j["expires"].as_u64().unwrap_or(0) <= now()
        {
            return Err("version".into());
        }
        Ok(())
    }
    fn rollback(&mut self) -> Result<()> {
        self.save(json!({"active":self.state["previous"],"state":"rollback","finished":now()}))
    }
    fn monitor(&mut self, done: &AtomicBool) -> Result<()> {
        let mut child = Some(
            Command::new(self.binary()?)
                .env("AGENT_UPDATE_STATUS", self.home.join("status.json"))
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .spawn()?,
        );
        let stdout = child.as_mut().unwrap().stdout.take().unwrap();
        let (tx, rx) = mpsc::sync_channel(4);
        thread::spawn(move || {
            for line in BufReader::new(stdout)
                .lines()
                .map_while(std::result::Result::ok)
            {
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    if tx.send(v).is_err() {
                        break;
                    }
                }
            }
        });
        let start = Instant::now();
        let mut pulse = start;
        let mut ready = None;
        let result = (|| -> Result<()> {
            while !done.load(Ordering::SeqCst) {
                if pulse.elapsed() >= Duration::from_secs(300) {
                    return Err("Agent heartbeat timeout".into());
                }
                if child.as_mut().unwrap().try_wait()?.is_some()
                    || (self.state["state"] == "checking" && start.elapsed().as_secs() >= 60)
                {
                    return Err("agent stopped".into());
                }
                let Ok(r) = rx.recv_timeout(Duration::from_millis(250)) else {
                    continue;
                };
                if r["ready"].is_boolean() && r["online"].is_boolean() && r["version"].is_string() {
                    pulse = Instant::now();
                }
                let ok = r["ready"] == true && r["version"] == self.state["active"];
                if self.state["state"] == "checking" {
                    if !ok {
                        ready = None;
                        continue;
                    }
                    if ready.get_or_insert_with(Instant::now).elapsed().as_secs() >= 3 {
                        if r["online"] == true {
                            self.save(json!({"state":"success","finished":now()}))?
                        } else {
                            self.save(json!({"state":"waiting","finished":null}))?
                        }
                    }
                } else if self.state["state"] == "waiting" {
                    if ok && r["online"] == true {
                        self.save(json!({"state":"success","finished":now()}))?
                    }
                } else {
                    let j = &r["request"];
                    if r["online"] == true
                        && r["ready"] == true
                        && j["id"].is_string()
                        && j["id"] != self.state["id"]
                        && j["expires"].as_u64().unwrap_or(0) > now()
                    {
                        if let Err(e) = self.install(j, r["version"].as_str().unwrap_or("")) {
                            eprintln!("Update rejected: {e}");
                            self.save(json!({"state":"rejected","finished":now()}))?;
                        } else {
                            stop(&mut child);
                            self.save(json!({"previous":self.state["active"],"active":j["version"],"state":"checking"}))?;
                            break;
                        }
                    }
                }
            }
            Ok(())
        })();
        stop(&mut child);
        result
    }
}
pub fn run(done: Arc<AtomicBool>) -> Result<()> {
    let home = PathBuf::from(env::var_os("UPDATE_HOME").ok_or("UPDATE_HOME")?);
    let _lock = state::lock(&home)?;
    let status = home.join("status.json");
    let mut m = Manager {
        home,
        source: env::var("UPDATE_SOURCE")?,
        key: VerifyingKey::from_public_key_pem(&fs::read_to_string(env::var(
            "UPDATE_PUBLIC_KEY",
        )?)?)?,
        state: if status.exists() {
            serde_json::from_slice(&fs::read(status)?)?
        } else {
            json!({"active":null,"state":"idle"})
        },
    };
    if m.state["state"] == "checking" {
        m.rollback()?
    } else if m.state["state"] == "downloading" {
        m.save(json!({"state":"rejected","finished":now()}))?
    }
    let mut failed = 0u32;
    while !done.load(Ordering::SeqCst) {
        let started = Instant::now();
        if let Err(e) = m.monitor(&done) {
            if m.state["state"] == "checking" {
                m.rollback()?
            } else {
                if started.elapsed() >= Duration::from_secs(600) {
                    failed = 0;
                }
                if failed >= 3 {
                    return Err(e);
                }
                eprintln!("Agent worker stopped: {e}; retry {}", failed + 1);
                for _ in 0..(10 << failed) {
                    if done.load(Ordering::SeqCst) {
                        return Ok(());
                    }
                    thread::sleep(Duration::from_millis(100));
                }
                failed += 1;
            }
        }
    }
    Ok(())
}

// Standalone services delegate restart to systemd, launchd or WinSW.
pub fn service_watchdog() -> Result<Option<mpsc::SyncSender<()>>> {
    if env::args().nth(1).as_deref() != Some("--service") {
        return Ok(None);
    }
    let Some(value) = env::var_os("FLOW_SERVICE_WATCHDOG_SECONDS") else {
        return Ok(None);
    };
    let seconds = value.to_str().ok_or("watchdog")?.parse::<u64>()?;
    if !(300..=3600).contains(&seconds) {
        return Err("watchdog range 300..3600".into());
    }
    let (tx, rx) = mpsc::sync_channel(1);
    thread::spawn(move || loop {
        match rx.recv_timeout(Duration::from_secs(seconds)) {
            Ok(()) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                eprintln!("Agent service loop timed out");
                std::process::exit(1);
            }
        }
    });
    Ok(Some(tx))
}
