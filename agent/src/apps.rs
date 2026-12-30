use super::*;
use container::cli;
use delivery::{digest, materialize, now, variables, Context, Download};
use std::{
    collections::{HashMap, VecDeque},
    path::{Path, PathBuf},
};
#[derive(Default)]
struct Journal {
    tail: String,
    events: VecDeque<String>,
    cursor: String,
}
impl Journal {
    fn record(&mut self, mut s: String, vars: &[(String, String)]) {
        for (_, v) in vars {
            if !v.is_empty() {
                s = s.replace(v, "••••")
            }
        }
        s = s.chars().take(1400).collect();
        self.tail.push_str(&s);
        self.tail.push('\n');
        if self.tail.len() > 3000 {
            self.tail = self
                .tail
                .chars()
                .rev()
                .take(2000)
                .collect::<String>()
                .chars()
                .rev()
                .collect();
        }
        self.events.push_back(s);
        while self.events.len() > 512 {
            self.events.pop_front();
        }
    }
    fn report(&self, v: &mut Value) {
        let mut bytes = 0;
        v["events"] = json!(self
            .events
            .iter()
            .take(100)
            .take_while(|s| {
                bytes += s.len() * 2 + 5;
                bytes < 11000
            })
            .collect::<Vec<_>>());
        v["logs"] = json!(self.tail);
    }
}
type Logs = Arc<Mutex<Journal>>;
fn reader(mut pipe: impl Read + Send + 'static, vars: Vec<(String, String)>, logs: Logs) {
    thread::spawn(move || {
        let mut data = [0u8; 4096];
        let mut pending = Vec::new();
        while let Ok(n) = pipe.read(&mut data) {
            for b in &data[..n] {
                if *b == 10 {
                    if !pending.is_empty() {
                        let t = time::OffsetDateTime::now_utc()
                            .format(&time::format_description::well_known::Rfc3339)
                            .unwrap_or_default();
                        logs.lock()
                            .unwrap()
                            .record(format!("{t} {}", String::from_utf8_lossy(&pending)), &vars);
                        pending.clear();
                    }
                } else if pending.len() < 8192 {
                    pending.push(*b)
                }
            }
            if n == 0 {
                break;
            }
        }
    });
}
struct Process {
    dir: tempfile::TempDir,
    file: PathBuf,
    child: Option<Child>,
    pid: PathBuf,
    stable: bool,
}
impl Process {
    fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            #[cfg(unix)]
            {
                use nix::{
                    sys::signal::{killpg, Signal},
                    unistd::Pid,
                };
                let group = Pid::from_raw(child.id() as i32);
                let _ = killpg(group, Signal::SIGTERM);
                for _ in 0..20 {
                    if child.try_wait().ok().flatten().is_some() && killpg(group, None).is_err() {
                        break;
                    }
                    thread::sleep(Duration::from_millis(50));
                }
                let _ = killpg(group, Signal::SIGKILL);
            }
            #[cfg(windows)]
            {
                let _ = Command::new("taskkill")
                    .args(["/T", "/F", "/PID", &child.id().to_string()])
                    .status();
            }
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_file(&self.pid);
        }
    }
    fn start(&mut self, c: &Context, name: &str, rule: &Value, logs: Logs) -> Result<()> {
        let data = c.root.join("app-data").join(name);
        fs::create_dir_all(&data)?;
        let mut vars = variables(rule)?;
        vars.push((
            "APP_DATA_DIR".into(),
            data.canonicalize()?.to_str().ok_or("path")?.into(),
        ));
        let mut cmd = Command::new(self.file.canonicalize()?);
        cmd.env_clear()
            .envs(vars.clone())
            .current_dir(self.dir.path())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
            if let Ok(s) = fs::read_to_string(&self.pid) {
                if let Ok(pid) = s.parse::<i32>() {
                    if pid > 0
                        && nix::sys::signal::killpg(nix::unistd::Pid::from_raw(pid), None).is_ok()
                    {
                        return Err("duplicate".into());
                    }
                }
            }
        }
        #[cfg(windows)]
        {
            cmd.env("SystemRoot", env::var("SystemRoot")?);
        }
        #[cfg(windows)]
        if let Ok(text) = fs::read_to_string(&self.pid) {
            if let Ok(id) = text.parse::<usize>() {
                if id > 0 && System::new_all().process(sysinfo::Pid::from(id)).is_some() {
                    return Err("duplicate".into());
                }
            }
        }
        let child = self.child.insert(cmd.spawn()?);
        reader(child.stdout.take().unwrap(), vars.clone(), logs.clone());
        reader(child.stderr.take().unwrap(), vars, logs);
        fs::write(&self.pid, child.id().to_string())?;
        Ok(())
    }
}
impl Drop for Process {
    fn drop(&mut self) {
        self.stop()
    }
}
#[derive(Default)]
struct App {
    revision: Value,
    download: Download,
    active: Option<Process>,
    prior: Option<Process>,
    logs: Logs,
    retries: u32,
    misses: u32,
    started: u64,
    retry_at: u64,
    failed: bool,
    container: Option<Container>,
    applied: bool,
}
fn valid_binary(path: &Path) -> Result<()> {
    let mut b = [0; 4];
    fs::File::open(path)?.read_exact(&mut b)?;
    if !match env::consts::OS {
        "linux" => b == *b"\x7fELF",
        "windows" => b.starts_with(b"MZ"),
        "macos" => matches!(u32::from_be_bytes(b), 0xcffaedfe | 0xcafebabe | 0xcafebabf),
        _ => false,
    } {
        return Err("executable".into());
    }
    Ok(())
}
fn limit(r: &Value) -> u32 {
    r["restartLimit"].as_i64().unwrap_or(3).clamp(0, 8) as u32
}
impl App {
    fn host(&mut self, c: &Context, p: &Value, name: &str, r: &Value) -> Result<Value> {
        #[cfg(unix)]
        if unsafe { nix::libc::geteuid() } == 0 {
            return Err("root".into());
        }
        let port = if r["healthPort"].is_null() {
            None
        } else {
            Some(
                r["healthPort"]
                    .as_u64()
                    .filter(|n| (1..=65535).contains(n))
                    .ok_or("port")? as u16,
            )
        };
        let path = r["healthPath"].as_str().unwrap_or("/");
        if !path.starts_with('/')
            || !path
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"/_.-".contains(&b))
        {
            return Err("health".into());
        }
        if !self.applied {
            let home = c.root.join("host-apps");
            fs::create_dir_all(&home)?;
            let dir = tempfile::Builder::new()
                .prefix("release-")
                .tempdir_in(&home)?;
            let file = materialize(c, p, &self.download.bundle, dir.path())?;
            valid_binary(&file)?;
            if let Some(mut old) = self.active.take() {
                old.stop();
                if old.stable {
                    self.prior = Some(old)
                }
            }
            let mut a = Process {
                dir,
                file,
                child: None,
                pid: home.join(format!("{name}.pid")),
                stable: false,
            };
            a.start(c, name, r, self.logs.clone())?;
            self.active = Some(a);
            self.started = now();
            self.applied = true;
        }
        let a = self.active.as_mut().ok_or("inactive")?;
        let mut ok = match a.child.as_mut() {
            Some(proc) => proc.try_wait()?.is_none(),
            None => false,
        };
        if ok && now().saturating_sub(self.started) >= 5000 {
            if let Some(port) = port {
                ok = health::status(port, path).is_ok_and(|s| (200..300).contains(&s));
            }
            if ok {
                self.misses = 0
            } else {
                self.misses += 1;
                if self.misses < 3 {
                    return Ok(json!({"status":"recovering"}));
                }
            }
        }
        if !ok {
            a.stop();
            if self.retries >= limit(r) {
                return Err("restart".into());
            }
            if self.retry_at == 0 {
                self.retry_at = now() + (1000 << self.retries).min(60000);
            }
            if now() < self.retry_at {
                return Ok(json!({"status":"recovering"}));
            }
            self.retries += 1;
            self.retry_at = 0;
            self.misses = 0;
            a.start(c, name, r, self.logs.clone())?;
            self.started = now();
        }
        let age = now().saturating_sub(self.started);
        if age >= 5000 {
            a.stable = true;
            self.prior = None;
        }
        if age >= 300000 {
            self.retries = 0
        }
        let mut out = json!({"status":if age>=5000{"running"}else{"recovering"}});
        if let Some(proc) = &a.child {
            let pid = sysinfo::Pid::from_u32(proc.id());
            let mut system = System::new();
            system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
            if let Some(item) = system.process(pid) {
                out["memory"] = json!(format!("{} MiB", item.memory() / 1048576));
                out["cpu"] = json!(format!("{:.1}%", item.cpu_usage()));
            }
        }
        Ok(out)
    }
}
struct Container {
    owner: String,
    name: String,
    current: Option<tempfile::TempDir>,
    old: Option<tempfile::TempDir>,
}
impl Container {
    fn new(c: &Context, app: &str) -> Self {
        let owner = digest(&c.token)[..24].to_owned();
        Self {
            name: format!("flow-app-{owner}-{}", &digest(app)[..20]),
            owner,
            current: None,
            old: None,
        }
    }
    fn inspect(&self, suffix: &str) -> Result<Value> {
        let name = format!("{}{suffix}", self.name);
        let id = cli(&[
            "ps",
            "-aq",
            "--no-trunc",
            "--filter",
            &format!("name=^/{name}$"),
        ])?;
        if id.is_empty() {
            return Ok(Value::Null);
        }
        let item: Value = serde_json::from_str(&cli(&["inspect", "--format", "{{json .}}", &id])?)?;
        if item["Config"]["Labels"]["flow.owner"] != self.owner {
            return Err("ownership".into());
        }
        Ok(item)
    }
    fn remove(&self, suffix: &str) -> Result<()> {
        let item = self.inspect(suffix)?;
        if let Some(id) = item["Id"].as_str() {
            cli(&["rm", "-f", "-v", id])?;
        }
        Ok(())
    }
    fn rollback(&mut self) -> Result<()> {
        self.remove("-next")?;
        if !self.inspect("-old")?.is_null() {
            self.remove("")?;
            cli(&["rename", &format!("{}-old", self.name), &self.name])?;
            cli(&["start", &self.name])?;
            self.current = self.old.take();
        }
        Ok(())
    }
    fn install(&mut self, c: &Context, p: &Value, b: &Value, r: &Value) -> Result<()> {
        let image = r["image"]
            .as_str()
            .filter(|i| {
                i.strip_prefix("sha256:")
                    .is_some_and(|s| control::valid(s, 64))
            })
            .ok_or("image")?;
        let meta: Value = serde_json::from_str(&cli(&[
            "image",
            "inspect",
            "--format",
            "{{json .}}",
            image,
        ])?)?;
        if meta["Os"] != "linux"
            || meta["Architecture"]
                != if cfg!(target_arch = "x86_64") {
                    "amd64"
                } else {
                    "arm64"
                }
            || !meta["Config"]["Volumes"].is_null()
        {
            return Err("image target".into());
        }
        let dir = tempfile::Builder::new()
            .prefix("container-")
            .tempdir_in(&c.root)?;
        let file = materialize(c, p, b, dir.path())?;
        let legacy = p["approval"].is_null();
        let (src, dst, entry) = if legacy {
            (file.as_path(), "/flow-app", "/flow-app".to_string())
        } else {
            (
                dir.path(),
                "/flow-bundle",
                format!(
                    "/flow-bundle/{}",
                    b["manifest"]["entry"].as_str().ok_or("entry")?
                ),
            )
        };
        let runtime = r["runtime"].as_str().ok_or("runtime")?;
        let program = match runtime {
            "native" => &entry,
            "node" => "node",
            "python" => "python3",
            "java" => "java",
            "dotnet" => "dotnet",
            _ => return Err("runtime".into()),
        };
        let next = format!("{}-next", self.name);
        self.remove("-next")?;
        let mut cmd = Command::new("docker");
        cmd.arg("create");
        for (k, v) in variables(r)? {
            cmd.args(["--env", &k]).env(k, v);
        }
        if !legacy {
            cmd.args(["--workdir", dst]);
        }
        let path = src.canonicalize()?;
        let path = path.to_str().filter(|p| !p.contains(',')).ok_or("path")?;
        cmd.args([
            "--pull=never",
            "--name",
            &next,
            "--label",
            &format!("flow.owner={}", self.owner),
            "--label",
            &format!("flow.target={}", p["target"].as_str().ok_or("target")?),
            "--mount",
            &format!("type=bind,src={path},dst={dst},readonly"),
            "--network",
            "none",
            "--user",
            "65532:65532",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges",
            "--read-only",
            "--tmpfs",
            "/tmp:rw,noexec,nosuid,size=16m",
            "--memory",
            "128m",
            "--cpus",
            "0.5",
            "--pids-limit",
            "64",
            "--log-driver",
            "local",
            "--log-opt",
            "max-size=1m",
            "--log-opt",
            "max-file=2",
            "--entrypoint",
            program,
            image,
        ]);
        if runtime == "java" {
            cmd.arg("-jar");
        }
        if runtime != "native" {
            cmd.arg(entry);
        }
        if !cmd.stdout(Stdio::null()).status()?.success() {
            return Err("create".into());
        }
        self.remove("-old")?;
        let prev = self.inspect("")?;
        if !prev.is_null() {
            if prev["State"]["Running"] == true {
                cli(&["stop", "-t", "3", &self.name])?;
            }
            cli(&["rename", &self.name, &format!("{}-old", self.name)])?;
        }
        self.old = self.current.replace(dir);
        cli(&["rename", &next, &self.name])?;
        cli(&["start", &self.name])?;
        Ok(())
    }
}
impl Drop for Container {
    fn drop(&mut self) {
        for s in ["", "-old", "-next"] {
            let _ = self.remove(s);
        }
    }
}
impl App {
    fn docker(&mut self, c: &Context, p: &Value, name: &str, r: &Value) -> Result<Value> {
        let d = self
            .container
            .get_or_insert_with(|| Container::new(c, name));
        let mut current = d.inspect("")?;
        if current.is_null() && !d.inspect("-old")?.is_null() {
            d.rollback()?;
            current = d.inspect("")?;
        }
        if current["Config"]["Labels"]["flow.target"] != p["target"]
            || current["Image"] != r["image"]
        {
            d.install(c, p, &self.download.bundle, r)?;
            self.started = now();
            self.applied = true;
            current = d.inspect("")?;
        } else if !self.applied || current["State"]["Running"] != true {
            if self.applied {
                if self.retries >= limit(r) {
                    return Err("restarts".into());
                }
                self.retries += 1;
            }
            cli(&["restart", "-t", "3", &d.name])?;
            self.started = now();
            self.applied = true;
            current = d.inspect("")?;
        }
        let mut log = self.logs.lock().unwrap();
        let vars = variables(r)?;
        let mut args = vec!["logs", "--timestamps", "--tail", "500"];
        let last = log.cursor.clone();
        if !last.is_empty() {
            args.extend(["--since", &last]);
        }
        args.push(&d.name);
        if let Ok(text) = cli(&args) {
            for line in text.lines() {
                if let Some((t, _)) = line.split_once(' ') {
                    if t.ends_with('Z') && t > last.as_str() {
                        log.cursor = t.into();
                        log.record(line.into(), &vars);
                    }
                }
            }
        }
        let age = now().saturating_sub(self.started);
        let health = &current["State"]["Health"]["Status"];
        if health == "unhealthy" || (health == "starting" && age > 90000) {
            return Err("health".into());
        }
        let ready = current["State"]["Running"] == true
            && age >= 5000
            && (health.is_null() || health == "healthy");
        if ready && d.old.is_some() {
            d.remove("-old")?;
            d.old = None;
        }
        let stats = cli(&[
            "stats",
            "--no-stream",
            "--format",
            "{{.CPUPerc}}|{{.MemUsage}}",
            &d.name,
        ])
        .unwrap_or_default();
        let (cpu, mem) = stats.split_once('|').unwrap_or_default();
        Ok(json!({"status":if ready{"running"}else{"recovering"},"cpu":cpu,"memory":mem}))
    }
    fn apply(&mut self, c: &Context, p: &Value, name: &str, online: bool) -> Result<Value> {
        let rule = &c.policy["apps"][name];
        let host = rule["runtime"] == "host";
        if self.revision != p["revision"] {
            self.revision = p["revision"].clone();
            self.download = Download::default();
            self.retries = 0;
            self.started = 0;
            self.retry_at = 0;
            self.misses = 0;
            self.failed = false;
            self.applied = false;
            let mut log = self.logs.lock().unwrap();
            log.tail.clear();
            log.cursor.clear();
        }
        if p["running"] != true || p["remove"] == true {
            if let Some(a) = &mut self.active {
                a.stop()
            }
            if !host {
                let d = self
                    .container
                    .get_or_insert_with(|| Container::new(c, name));
                if d.inspect("")?["State"]["Running"] == true {
                    cli(&["stop", "-t", "3", &d.name])?;
                }
            }
            if p["remove"] == true {
                self.container = None;
                self.active = None;
                self.prior = None;
                return Ok(json!({"status":"removed"}));
            }
            return Ok(json!({"status":"stopped"}));
        }
        if self.failed {
            return Ok(json!({"status":"failed"}));
        }
        if !self.applied {
            if p["paused"] == true || self.download.next > now() || self.download.tries >= 6 {
                return Ok(self.download.progress(p));
            }
            match self.download.prepare(c, p, online) {
                Ok(true) => (),
                Ok(false) => return Ok(self.download.progress(p)),
                Err(e) => {
                    eprintln!("Software package: {e}");
                    self.download.tries += 1;
                    self.download.next = now() + (1000 << self.download.tries).min(60000);
                    return Ok(self.download.progress(p));
                }
            }
        }
        let result = if host {
            self.host(c, p, name, rule)
        } else {
            self.docker(c, p, name, rule)
        };
        let mut report = match result {
            Ok(v) => v,
            Err(e) => {
                eprintln!("Application {name}: {e}");
                self.failed = true;
                if let Some(d) = self.container.as_mut() {
                    d.rollback()?;
                }
                if let Some(mut old) = self.prior.take() {
                    self.active = None;
                    old.start(c, name, rule, self.logs.clone())?;
                    self.active = Some(old);
                }
                json!({"status":"failed"})
            }
        };
        self.logs.lock().unwrap().report(&mut report);
        report["retries"] = json!(self.retries);
        Ok(report)
    }
}
// Persist unacknowledged log rows between process restarts. Only local,
// policy-approved names may be used as journal paths.
fn flush_events(root: &Path, name: &str, a: &App) -> Result<()> {
    let dir = root.join("host-apps");
    fs::create_dir_all(&dir)?;
    let file = format!("{name}.events");
    let mut log = a.logs.lock().unwrap();
    if log.events.is_empty() {
        if dir.join(&file).is_file() {
            fs::remove_file(dir.join(file))?;
        }
        return Ok(());
    }
    loop {
        let b = serde_json::to_vec(&log.events)?;
        if b.len() <= 1048576 {
            if fs::read(dir.join(&file)).ok().as_ref() != Some(&b) {
                state::replace(&dir, &file, &b)?;
            }
            return Ok(());
        }
        log.events.pop_front();
    }
}
fn read_events(root: &Path, name: &str) -> App {
    let a = App::default();
    let file = root.join("host-apps").join(format!("{name}.events"));
    if file
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() <= 1048576)
    {
        if let Ok(b) = fs::read(file) {
            if let Ok(events) = serde_json::from_slice::<VecDeque<String>>(&b) {
                if events.len() <= 512 {
                    a.logs.lock().unwrap().events = events;
                }
            }
        }
    }
    a
}
fn sweep(c: &Context, plans: &[Value], saved: &HashMap<String, Value>) {
    let Ok(dirs) = fs::read_dir(c.root.join("transfer")) else {
        return;
    };
    for dir in dirs.flatten() {
        let Ok(id) = dir.file_name().into_string() else {
            continue;
        };
        if !control::valid(&id, 64)
            || !dir.file_type().is_ok_and(|t| t.is_dir())
            || plans.iter().any(|p| p["approval"] == id)
            || saved.values().any(|v| v["plan"]["approval"] == id)
        {
            continue;
        }
        if dir
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age.as_secs() > 604800)
        {
            let _ = fs::remove_dir_all(dir.path());
        }
    }
}
fn save(c: &Context, saved: &HashMap<String, Value>) -> Result<()> {
    let bytes = serde_json::to_vec(
        &json!({"owner":digest(&c.token),"apps":saved.values().collect::<Vec<_>>()}),
    )?;
    if fs::read(c.root.join("app-stable.json")).ok().as_ref() != Some(&bytes) {
        state::replace(&c.root, "app-stable.json", &bytes)?;
    }
    Ok(())
}
pub fn run(done: Arc<AtomicBool>) -> Result<()> {
    let policy: Value = serde_json::from_slice(&fs::read(env::args().nth(2).ok_or("policy")?)?)?;
    let renewed = PathBuf::from(env::args().nth(3).ok_or("cert")?);
    let root = if renewed.is_dir() {
        renewed.clone()
    } else {
        renewed.parent().ok_or("state")?.to_owned()
    };
    let c = Context {
        policy,
        root,
        renewed,
        token: env::var("DEVICE_TOKEN")?,
    };
    let rules = c.policy["apps"].as_object().ok_or("apps")?;
    let allowed: Vec<_> = rules
        .iter()
        .map(|(k, r)| format!("{k}/{}", r["runtime"].as_str().unwrap_or("")))
        .collect();
    let approvals = rules
        .values()
        .flat_map(|r| r["approvals"].as_array().into_iter().flatten())
        .collect::<Vec<_>>();
    let (os, arch) = supervisor::platform();
    let mut saved = HashMap::new();
    let mut apps: HashMap<String, App> = HashMap::new();
    let mut reports: Vec<Value> = vec![];
    let mut plans = vec![];
    let mut last_sweep = 0;
    let snap: Value = fs::read(c.root.join("app-stable.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    if snap["owner"] == digest(&c.token) {
        for item in snap["apps"].as_array().into_iter().flatten() {
            let p = &item["plan"];
            if let Some(n) = p["app"].as_str().filter(|n| delivery::name(n)) {
                if c.policy["apps"][n]["offlineStart"] == true
                    && p["running"] == true
                    && p["remove"] != true
                    && p["approval"].is_string()
                {
                    saved.insert(n.into(), item.clone());
                    plans.push(p.clone());
                }
            }
        }
    }
    let flag = done.clone();
    thread::spawn(move || {
        let _ = std::io::stdin().read(&mut [0]);
        flag.store(true, Ordering::SeqCst);
    });
    while !done.load(Ordering::SeqCst) {
        let result=c.post(&Value::Null,json!({"arch":arch,"platform":os,"allowed":allowed,"approvals":approvals,"reports":reports,"v2":true,"transferControl":true}));
        let online = result.is_ok();
        match result {
            Ok(v) => {
                plans = v["desired"].as_array().ok_or("desired")?.clone();
                for a in apps.values() {
                    if let Some(r) = reports.iter().find(|r| r["revision"] == a.revision) {
                        if let Some(s) = r["events"]
                            .as_array()
                            .and_then(|rows| rows.last())
                            .and_then(Value::as_str)
                        {
                            let mut log = a.logs.lock().unwrap();
                            if let Some(i) = log.events.iter().position(|x| x == s) {
                                log.events.drain(..=i);
                            }
                        }
                    }
                }
                apps.retain(|k, _| plans.iter().any(|p| p["app"] == *k));
                saved.retain(|k, _| {
                    plans.iter().any(|p| {
                        p["app"] == *k
                            && (p["running"] == true || p["hold"] == true)
                            && p["remove"] != true
                    })
                });
                save(&c, &saved)?;
            }
            Err(e) if e.to_string().starts_with("HTTP 403") => {
                apps.clear();
                saved.clear();
                plans.clear();
                reports.clear();
                save(&c, &saved)?;
            }
            Err(_) => (),
        }
        let mut rows = vec![];
        let mut busy = false;
        if online {
            reports.clear();
        }
        for p in &plans {
            if p["hold"] == true || done.load(Ordering::SeqCst) {
                continue;
            }
            let Some(n) = p["app"]
                .as_str()
                .filter(|n| delivery::name(n) && rules.contains_key(*n))
            else {
                continue;
            };
            let prior = saved.get(n);
            if !online && !prior.is_some_and(|v| v["plan"]["revision"] == p["revision"]) {
                continue;
            }
            let a = apps
                .entry(n.into())
                .or_insert_with(|| read_events(&c.root, n));
            if a.revision.is_null() && prior.is_some_and(|v| v["plan"]["revision"] == p["revision"])
            {
                a.revision = p["revision"].clone();
                a.download.bundle = prior.unwrap()["bundle"].clone();
            }
            let mut report = a.apply(&c, p, n, online).unwrap_or_else(|e| {
                eprintln!("Software: {e}");
                json!({"status":"failed"})
            });
            if report["status"] == "removed" {
                a.logs.lock().unwrap().events.clear();
            }
            if let Err(e) = flush_events(&c.root, n, a) {
                eprintln!("App log: {e}");
            }
            report["revision"] = p["revision"].clone();
            if report["status"] == "running"
                && p["approval"].is_string()
                && rules[n]["offlineStart"] == true
            {
                saved.insert(n.into(), json!({"plan":p,"bundle":a.download.bundle}));
            }
            let t = &report["transfer"];
            busy |= t.is_object() && p["paused"] != true;
            let pct = t["total"]
                .as_u64()
                .filter(|v| *v > 0)
                .map(|v| t["bytes"].as_u64().unwrap_or(0) * 100 / v);
            rows.push(json!({"name":n,"version":p["version"],"status":report["status"],"percent":pct,"paused":p["paused"],"retries":report["retries"]}));
            reports.retain(|r| r["revision"] != p["revision"]);
            reports.push(report);
        }
        if online {
            if now().saturating_sub(last_sweep) > 3600000 {
                sweep(&c, &plans, &saved);
                last_sweep = now();
            }
            save(&c, &saved)?;
        }
        state::replace(
            &c.root,
            "app-status.json",
            &serde_json::to_vec(&json!({"at":now(),"rows":rows}))?,
        )?;
        for _ in 0..if busy { 4 } else { 12 } {
            if done.load(Ordering::SeqCst) {
                break;
            }
            thread::sleep(Duration::from_millis(250));
        }
    }
    Ok(())
}
