mod apps;
mod archive;
mod bootstrap;
mod broker;
mod config_files;
mod container;
mod control;
mod delivery;
mod editor;
mod field;
mod health;
mod instances;
mod isolation;
mod local;
mod logbook;
mod preflight;
mod profiles;
mod releases;
mod runtime;
mod stability;
mod state;
mod supervisor;
mod uns;
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{BufRead, BufReader, Read},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use sysinfo::System;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
#[derive(Default)]
struct Output {
    status: String,
    red_version: String,
    logs: Vec<String>,
    book: Arc<Mutex<logbook::Book>>,
}
type Shared = Arc<Mutex<Output>>;
fn collect(stream: impl Read + Send + 'static, output: Shared, stdout: bool) {
    thread::spawn(move || {
        for line in BufReader::new(stream)
            .lines()
            .map_while(std::result::Result::ok)
        {
            let mut o = output.lock().unwrap();
            if let Some((_, v)) = line.split_once("Node-RED version: v") {
                o.red_version = v.trim().chars().take(32).collect();
            }
            if stdout && line.contains("Started flows") {
                o.status = "실행 중".into()
            }
            o.book.lock().unwrap().push(&line);
            o.logs.push(line.chars().take(400).collect());
            if o.logs.len() > 60 {
                o.logs.remove(0);
            }
        }
    });
}
fn stop(child: &mut Option<Child>) {
    if let Some(mut p) = child.take() {
        if p.try_wait().ok().flatten().is_some() {
            return;
        }
        #[cfg(unix)]
        {
            let _ = nix::sys::signal::kill(
                nix::unistd::Pid::from_raw(p.id() as i32),
                nix::sys::signal::Signal::SIGTERM,
            );
            for _ in 0..50 {
                if p.try_wait().ok().flatten().is_some() {
                    return;
                }
                thread::sleep(Duration::from_millis(100))
            }
        }
        let _ = p.kill();
        let _ = p.wait();
    }
}
const ISOLATED: &str = "재시작 한도 초과 · 수동 재시작 필요";
fn retry_limit(stable: &Value) -> u64 {
    stable["restartLimit"].as_u64().unwrap_or(3).min(8)
}
fn main() -> Result<()> {
    if env::args().nth(1).as_deref() == Some("--editor") {
        return editor::run();
    }
    if matches!(
        env::args().nth(1).as_deref(),
        Some("--enroll" | "--enroll-dir")
    ) {
        return control::enroll();
    }
    if env::args().nth(1).as_deref() == Some("--check-update-key") {
        use ed25519_dalek::pkcs8::DecodePublicKey;
        ed25519_dalek::VerifyingKey::from_public_key_pem(&fs::read_to_string(
            env::args().nth(2).ok_or("update.pub")?,
        )?)?;
        return Ok(());
    }
    if env::args().nth(1).as_deref() == Some("--service") {
        control::configure()?;
    }
    if env::args().nth(1).as_deref() == Some("--version") {
        println!("flow-agent {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if !matches!(
        env::var("RUNTIME_DRIVER")
            .unwrap_or_else(|_| "process".into())
            .as_str(),
        "process" | "docker"
    ) {
        return Err("Invalid runtime driver".into());
    }
    let done = Arc::new(AtomicBool::new(false));
    let signal = done.clone();
    ctrlc::set_handler(move || signal.store(true, Ordering::SeqCst))?;
    if env::args().nth(1).as_deref() == Some("--software") {
        return apps::run(done);
    }
    if env::args().nth(1).as_deref() == Some("--container") {
        return container::run(done);
    }
    if env::args().nth(1).as_deref() == Some("--supervise") {
        return supervisor::run(done);
    }
    if env::args().nth(1).as_deref() == Some("--service")
        && std::path::Path::new("update.pub").is_file()
    {
        env::set_var(
            "UPDATE_HOME",
            std::path::PathBuf::from(env::var_os("STATE").unwrap()).join("updates"),
        );
        env::set_var("UPDATE_PUBLIC_KEY", "update.pub");
        env::set_var("UPDATE_SOURCE", fs::read_to_string("update.url")?.trim());
        return supervisor::run(done);
    }
    if env::args().nth(1).as_deref() == Some("--discover") {
        return instances::discover();
    }
    if let Some(command) = env::args().nth(1) {
        if command == "--instances" {
            return instances::multi(&env::args().nth(2).ok_or("설정 파일 경로 필요")?, done);
        }
        if command != "--service" {
            return Err("알 수 없는 옵션".into());
        }
    }
    let key = match env::var("DEVICE_TOKEN_FILE") {
        Ok(file) => fs::read_to_string(file)?.trim().to_string(),
        Err(_) => env::var("DEVICE_TOKEN")?,
    };
    if key.len() != 48 || !key.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("Invalid DEVICE_TOKEN".into());
    }
    let port = env::var("RED_PORT")
        .unwrap_or("1880".into())
        .parse::<u16>()?;

    serve(key, port, done, field::start(), None)
}
fn serve(
    key: String,
    port: u16,
    done: Arc<AtomicBool>,
    equipment: Arc<Mutex<Value>>,
    instance: Option<String>,
) -> Result<()> {
    let root = env::current_dir()?
        .join(env::var("STATE").unwrap_or(".state".into()))
        .join(&key[..16]);
    let _lock = if instance.is_none() {
        Some(state::lock(&root)?)
    } else {
        None
    };
    let mut disk_at = Instant::now();
    let mut disk = None;
    let mut available = None;
    let mut missed = 0u32;
    let mut events: Vec<Value> = fs::read(root.join("events.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    state::event(&root, &mut events, "agent-start", 0);
    let saved = state::load(&root).unwrap_or_else(|e| {
        eprintln!("복구 상태 읽기 실패: {e}");
        Value::Null
    });
    let mut stable = saved["stable"].clone();
    let mut boot = saved["active"] == true
        && stable.is_object()
        && env::var("OFFLINE_START").as_deref() != Ok("0");
    let control_port = env::var("PORT").unwrap_or("3100".into()).parse()?;
    let cert_name = if let Ok(file) = env::var("DEVICE_CERT") {
        use sha2::{Digest, Sha256};
        format!(".renewed-{:x}.pem", Sha256::digest(fs::read(file)?))
    } else {
        String::new()
    };
    let renewed = root.join(&cert_name);
    let mut broker = broker::Broker::new(&key, control_port, &renewed)?;
    let started = Instant::now();
    let mut retry_at: Option<Instant> = None;
    let mut recovered = false;
    let mut restarts = 0u64;
    let mut reconnects = 0u64;
    let mut disconnected = false;
    let mut sync_ms: Option<u64> = None;
    let mut sync_errors = 0u64;
    let mut config_error = false;
    let mut offline_since = Instant::now();
    let mut last_offline = 0u64;
    let mut stability = stability::Stability::default();
    let mut checkpoint_dirty = false;
    let mut enabled = false;
    let mut system = System::new();
    system.refresh_cpu_all();
    let cpu_model = system
        .cpus()
        .first()
        .map(|c| c.brand().to_owned())
        .unwrap_or_default();
    let host_name = System::host_name().unwrap_or_default();
    let mut bridge: Option<Child> = None;
    let mut child: Option<Child> = None;
    let book = Arc::new(Mutex::new(logbook::Book::load(&root)));
    let new_output = || {
        Arc::new(Mutex::new(Output {
            book: book.clone(),
            ..Default::default()
        }))
    };
    let mut output = new_output();
    if !runtime::docker() && !stable.is_object() {
        if let Some(version) = instances::entry()
            .ok()
            .and_then(|p| instances::version(p.parent()?).ok())
        {
            output.lock().unwrap().red_version = version;
        }
    }
    let mut generation = 0;
    let mut current = 0;
    let mut editing = false;
    let mut failure = String::new();
    let mut retries = 0;
    let mut probe_path = stable["probePath"].as_str().unwrap_or("").to_owned();
    let mut probe_at = Instant::now();
    let mut probe_code: i32 = 0;
    let mut probe_ms = 0;
    let update_status = env::var_os("AGENT_UPDATE_STATUS");
    let mut last_generation = 0;
    if saved["isolated"] == true {
        boot = false;
        generation = saved["generation"].as_u64().unwrap_or(0);
        failure = ISOLATED.into();
        output.lock().unwrap().status = "장애 격리".into();
    }
    let mut local = local::Dashboard::start(&root, &renewed, instance.is_none());
    let mut software: Option<std::process::Child> = None;
    let mut software_retry = None;
    let watchdog = supervisor::service_watchdog()?;
    let policy = env::var("FLOW_APP_POLICY").unwrap_or_else(|_| "config/software.json".into());
    while !done.load(Ordering::SeqCst) {
        if let Some(tx) = &watchdog {
            let _ = tx.try_send(());
        }
        if software
            .as_mut()
            .is_some_and(|c| matches!(c.try_wait(), Ok(Some(_))))
        {
            software = None;
        }
        if software.is_none()
            && std::path::Path::new(&policy).is_file()
            && software_retry.is_none_or(|t: Instant| t.elapsed().as_secs() >= 30)
        {
            software_retry = Some(Instant::now());
            let mut helper = Command::new(env::current_exe()?);
            helper
                .env_clear()
                .env("DEVICE_TOKEN", &key)
                .arg("--software")
                .arg(&policy)
                .arg(&renewed)
                .stdin(std::process::Stdio::piped());
            for k in [
                "PATH",
                "HOME",
                "USERPROFILE",
                "SystemRoot",
                "PORT",
                "MQTT_HOST",
                "MQTT_CA",
                "EDITOR_TLS_PORT",
                "DEVICE_CERT",
                "DEVICE_KEY",
            ] {
                if let Ok(v) = env::var(k) {
                    helper.env(k, v);
                }
            }
            software = helper
                .spawn()
                .map_err(|e| eprintln!("Software manager: {e}"))
                .ok();
        }
        let attempt = || -> Result<()> {
            if let Some(p) = &mut child {
                if p.try_wait()?.is_some() {
                    state::event(&root, &mut events, "exit", current);
                    child = None;
                    editing = false;
                    if retries < retry_limit(&stable) && enabled && stable.is_object() {
                        retry_at = Some(Instant::now() + Duration::from_secs(1 << retries));
                        retries += 1;
                    } else {
                        failure = ISOLATED.into();
                    }
                    output.lock().unwrap().status = "프로세스 종료".into();
                }
            }
            if failure == ISOLATED && enabled {
                enabled = false;
                retry_at = None;
                checkpoint_dirty = true;
                output.lock().unwrap().status = "장애 격리".into();
                state::event(&root, &mut events, "isolated", current);
            }
            if checkpoint_dirty {
                match state::checkpoint(&root, enabled, generation, &stable, &failure) {
                    Ok(()) => checkpoint_dirty = false,
                    Err(e) => eprintln!("상태 저장 실패: {e}"),
                }
            }
            if editing && child.is_some() {
                if let Some(p) = &mut bridge {
                    if p.try_wait()?.is_some() {
                        bridge = None;
                    }
                }
                if bridge.is_none() {
                    let mut helper = Command::new(env::current_exe()?);
                    helper
                        .arg("--editor")
                        .env_clear()
                        .env("PATH", env::var("PATH")?)
                        .env("DEVICE_TOKEN", &key)
                        .env("RED_PORT", port.to_string())
                        .stdin(Stdio::piped());
                    if let Ok(ca) = env::var("MQTT_CA") {
                        helper.env("MQTT_CA", ca);
                    }
                    for k in [
                        "PORT",
                        "MQTT_HOST",
                        "EDITOR_TLS_PORT",
                        "DEVICE_CERT",
                        "DEVICE_KEY",
                    ] {
                        if let Ok(v) = env::var(k) {
                            helper.env(k, v);
                        }
                    }
                    if renewed.is_file() {
                        helper.env("DEVICE_CERT", &renewed);
                    }
                    bridge = Some(helper.spawn()?);
                }
            } else {
                stop(&mut bridge)
            }
            if child.is_none() || stable["healthPath"].as_str() != Some(probe_path.as_str()) {
                probe_code = 0;
                missed = 0;
            } else if !probe_path.is_empty() && Instant::now() >= probe_at {
                let before = Instant::now();
                probe_code = health::status(port, &probe_path)
                    .map(i32::from)
                    .unwrap_or(-1);
                probe_ms = before.elapsed().as_millis() as u64;
                probe_at = Instant::now() + Duration::from_secs(10);
                missed = health::misses(missed, probe_code, stable["watchdog5xx"] == true);
                if missed >= 3
                    && stable["watchdog"] == true
                    && !editing
                    && enabled
                    && retry_limit(&stable) > 0
                {
                    state::event(&root, &mut events, "watchdog", current);
                    stop(&mut bridge);
                    stop(&mut child);
                    if retries < retry_limit(&stable) {
                        retry_at = Some(Instant::now() + Duration::from_secs(1 << retries));
                        retries += 1;
                    } else {
                        failure = ISOLATED.into();
                    }
                    missed = 0;
                    output.lock().unwrap().status = "무응답 복구 대기".into();
                }
            }
            let healthy = child
                .as_ref()
                .filter(|_| {
                    enabled
                        && missed == 0
                        && (probe_code == 0 || (200..300).contains(&probe_code))
                        && output.lock().unwrap().status == "실행 중"
                })
                .map(Child::id);
            let stable_seconds = stability.healthy_seconds(healthy, Instant::now());
            if retries > 0 && stable_seconds >= 300 && retry_at.is_none() {
                retries = 0;
                state::event(&root, &mut events, "retry-reset", current);
            }
            system.refresh_cpu_usage();
            system.refresh_memory();
            let mut report = {
                let o = output.lock().unwrap();
                json!({"redVersion":o.red_version,"probeCapable":true,"probePath":probe_path,"probeCode":probe_code,"probeMs":probe_ms,"healthCapable":true,"healthPassed":stable["healthPath"].as_str().unwrap_or(""),"agentUptime":started.elapsed().as_secs(),"restarts":restarts,"reconnects":reconnects,"recovered":recovered,"stateError":checkpoint_dirty,"failure":failure,"current":current,"generation":generation,"status":o.status,"logs":o.logs,"port":port,"agent":env!("CARGO_PKG_VERSION"),"cpu":system.global_cpu_usage(),"memory":system.used_memory(),"total":system.total_memory(),"os":System::long_os_version(),"arch":env::consts::ARCH})
            };
            report["targetPlatform"] = json!(if env::consts::OS == "macos" {
                "darwin"
            } else if cfg!(windows) {
                "win32"
            } else {
                env::consts::OS
            });
            report["targetArch"] = json!(match env::consts::ARCH {
                "aarch64" => "arm64",
                "x86_64" => "x64",
                other => other,
            });
            report["policyCapable"] = json!(true);
            report["managerCapable"] = json!(true);
            if Instant::now() >= disk_at {
                available = fs2::available_space(&root).ok();
                disk = fs2::statvfs(&root).ok().and_then(|s| {
                    let total = s.total_space();
                    (total > 0).then(|| {
                        100.0 * total.saturating_sub(s.available_space()) as f64 / total as f64
                    })
                });
                disk_at = Instant::now() + Duration::from_secs(10);
            }
            report["releaseCapable"] = json!(!runtime::docker() && instance.is_none());
            report["activeRelease"] = stable["runtimeRelease"]["sha256"].clone();
            report["autoRenew"] = json!(!cert_name.is_empty());
            report["archiveCapable"] = json!(!runtime::docker());
            report["equipment"] = equipment.lock().unwrap().clone();
            report["disk"] = json!(disk);
            report["availableBytes"] = json!(available);
            report["extendedRecovery"] = json!(true);
            report["guardCapable"] = json!(true);
            let (cpu_high, ram_high) = stability.pressure(
                system.global_cpu_usage(),
                system.used_memory(),
                system.total_memory(),
                Instant::now(),
            );
            report["cpuHigh"] = json!(cpu_high);
            report["ramHigh"] = json!(ram_high);
            report["diskLow"] = json!(
                disk.is_some_and(|v| v >= 90.)
                    || available.is_some_and(|bytes| bytes / 1048576
                        < stable["reserveMiB"].as_u64().unwrap_or(0).max(512))
            );
            report["healthySeconds"] = json!(stable_seconds);
            report["lastOfflineSeconds"] = json!(last_offline);
            report["retryInSeconds"] = json!(retry_at.map(|at| at
                .saturating_duration_since(Instant::now())
                .as_millis()
                .div_ceil(1000)
                as u64));
            report["watchdogMisses"] = json!(missed);
            report["agentEvents"] = json!(events);
            if !runtime::docker() {
                if let Some(p) = child.as_ref() {
                    let pid = sysinfo::Pid::from_u32(p.id());
                    system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
                    if let Some(proc) = system.process(pid) {
                        report["processSeconds"] = json!(proc.run_time());
                        report["processBytes"] = json!(proc.memory());
                        report["processCpu"] = json!(proc.cpu_usage());
                    }
                }
            }
            report["cpuModel"] = json!(cpu_model);
            report["cpuThreads"] = json!(system.cpus().len());
            report["hostName"] = json!(host_name);
            report["restartLimitApplied"] = json!(retry_limit(&stable));
            report["retriesUsed"] = json!(retries);
            report["activeProfile"] = stable["profile"].clone();
            report["packageInventory"] = stable["packageInventory"].clone();
            if !runtime::docker() {
                let names: Vec<_> = fs::read_dir("agent/profiles")
                    .into_iter()
                    .flatten()
                    .flatten()
                    .filter(|e| {
                        e.path().join("package-lock.json").is_file()
                            && e.path().join("package.json").is_file()
                    })
                    .filter_map(|e| e.file_name().into_string().ok())
                    .filter(|n| !n.starts_with('.'))
                    .take(128)
                    .collect();
                report["packageDownload"] = json!(true);
                let mut profiles = names;
                profiles.extend(
                    fs::read_dir(root.join("approved"))
                        .into_iter()
                        .flatten()
                        .flatten()
                        .filter_map(|e| e.file_name().into_string().ok())
                        .filter(|n| n.starts_with("pkg-"))
                        .take(128),
                );
                report["availableProfiles"] = json!(profiles);
            }
            report["runtimePid"] = json!(child.as_ref().map(|p| p.id()));
            report["volumeApplied"] = stable["volumeId"].clone();
            report["localRuntimePolicy"] = json!(env::var_os("FLOW_RUNTIME_POLICY_FILE").is_some());
            report["runtimeDriver"] = json!(if runtime::docker() {
                "docker"
            } else {
                "process"
            });
            if runtime::docker() {
                report["runtimeNetwork"] = json!("stopped");
                if child.is_some() {
                    report["runtimeNetwork"] =
                        json!(stable["network"]["mode"].as_str().unwrap_or("isolated"));
                    if let Ok(data) = fs::read(root.join("runtime-stats.json")) {
                        report["runtimeStats"] =
                            serde_json::from_slice(&data).unwrap_or(Value::Null);
                    }
                }
                report["runtimeSize"] = json!(runtime::size(&stable));
                report["runtimeImage"] = stable["runtimeImage"].clone();
            }
            if editing {
                if let Ok(data) = fs::read(root.join("flows.json")) {
                    if data.len() < 1000000 {
                        report["live"] = serde_json::from_slice(&data).unwrap_or(Value::Null)
                    }
                }
            }
            if let Some(path) = &update_status {
                report["managedUpdates"] = json!(true);
                if let Ok(data) = fs::read(path) {
                    report["agentUpdate"] = serde_json::from_slice(&data).unwrap_or(Value::Null);
                }
            }
            if let Some(ref id) = instance {
                report["instanceId"] = json!(id);
            }
            book.lock().unwrap().report(&root, &mut report);
            let snapshot = local.as_ref().map(|_| {
                let mut view = report.clone();
                let summaries: Vec<_> = report["logs"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| {
                        let line = v.as_str()?;
                        let level = if line.contains("[error]") {
                            "error"
                        } else if line.contains("[warn]") {
                            "warn"
                        } else if line.contains("[debug]") {
                            "debug"
                        } else {
                            "info"
                        };
                        let topic = [
                            "Starting flows",
                            "Started flows",
                            "Stopping flows",
                            "Stopped flows",
                            "Server now running",
                            "Loading palette nodes",
                            "Node-RED version",
                            "Node.js  version",
                            "Flows file",
                            "Waiting for missing types",
                            "Error loading",
                            "Settings file",
                        ]
                        .into_iter()
                        .find(|s| line.contains(s))
                        .unwrap_or("Node-RED");
                        let stamp = line.split(" - [").next().unwrap_or("");
                        let stamp = if stamp.len() <= 30
                            && stamp.contains(':')
                            && stamp
                                .chars()
                                .all(|c| c.is_ascii_digit() || " :.-".contains(c))
                        {
                            stamp
                        } else {
                            ""
                        };
                        Some(json!({"level":level,"topic":topic,"time":stamp}))
                    })
                    .collect();
                view["runtimeLog"] = json!(summaries);
                for k in ["logs", "logBatch", "live", "packageInventory", "equipment"] {
                    view[k] = Value::Null;
                }
                view
            });
            report["configDigest"] =
                json!(config_files::digest(&root).unwrap_or_else(|_| "error".to_owned()));
            report["configError"] = json!(config_error);
            report["syncMs"] = json!(sync_ms);
            report["syncFailures"] = json!(sync_errors);
            let before_sync = Instant::now();
            let mut result = broker.sync(report);
            if result.is_ok() {
                sync_ms = Some(before_sync.elapsed().as_millis() as u64)
            } else {
                sync_errors = sync_errors.saturating_add(1)
            }
            if let (Some(local), Some(view)) = (&mut local, snapshot) {
                local.report(view, result.as_ref().ok());
            }
            if let Ok(cmd) = &mut result {
                if let Some(payload) = cmd.as_object_mut().and_then(|m| m.remove("configPayload")) {
                    config_error = config_files::apply(&root, &payload).is_err();
                }
                if let Some(id) = cmd["logAck"].take().as_str() {
                    book.lock().unwrap().ack(id);
                }
            }
            if update_status.is_some() {
                let online = result.is_ok();
                let ready = generation > 0
                    && failure.is_empty()
                    && !checkpoint_dirty
                    && (if enabled {
                        child.is_some() && output.lock().unwrap().status == "실행 중"
                    } else {
                        output.lock().unwrap().status == "중지됨"
                    });
                let request = result.as_ref().ok().and_then(|v| {
                    if v["generation"] == generation && !editing && ready {
                        v.get("agentUpdate")
                    } else {
                        None
                    }
                });
                println!(
                    "{}",
                    json!({"ready":ready,"online":online,"request":request,"version":env!("CARGO_PKG_VERSION")})
                );
            }
            if result.is_err() {
                if !disconnected {
                    eprintln!("MQTT 연결 대기");
                    offline_since = Instant::now();
                    disconnected = true;
                    state::event(&root, &mut events, "offline", current);
                }
                if broker.denied() {
                    boot = false;
                    retry_at = None;
                    enabled = false;
                    stop(&mut bridge);
                    stop(&mut child);
                    editing = false;
                    generation = 0;
                    output.lock().unwrap().status = "장치 인증 거부".into();
                    if !root.join("denied").exists() {
                        state::replace(&root, "denied", b"1")?;
                    }
                    return Ok(());
                }
            } else {
                if disconnected {
                    last_offline = offline_since.elapsed().as_secs();
                    reconnects += 1;
                    state::event(&root, &mut events, "online", current);
                    disconnected = false;
                }
                if root.join("denied").exists() {
                    fs::remove_file(root.join("denied"))?;
                }
            }
            let cold = boot && result.is_err() && !root.join("denied").exists();
            boot = false;
            let retry = retry_at.is_some_and(|at| at <= Instant::now())
                && result.as_ref().map_or(true, |c| {
                    c["generation"] == generation && c["running"] == true
                });
            if cold || retry {
                if cold {
                    generation = saved["generation"].as_u64().unwrap_or(0);
                    failure = saved["failure"].as_str().unwrap_or_default().to_owned();
                    enabled = true;
                } else {
                    restarts += 1
                }
                retry_at = None;
                output = new_output();
                let res = prepare(&stable, &root, port)
                    .and_then(|dir| launch(&stable, &root, port, &mut child, &output, &done, &dir));
                match res {
                    Ok(()) => {
                        current = stable["version"].as_u64().unwrap_or(0);
                        if failure.starts_with("로컬 복구 실패") {
                            failure.clear();
                        }
                        recovered = true;
                        state::event(&root, &mut events, "recovered", current);
                        if cold {
                            eprintln!("오프라인 복구 v{current}");
                        }
                    }
                    Err(e) => {
                        stop(&mut child);
                        failure = format!("로컬 복구 실패 · {e}");
                        output.lock().unwrap().status = "복원 실패".into();
                        if retries < retry_limit(&stable) {
                            retry_at = Some(Instant::now() + Duration::from_secs(1 << retries));
                            retries += 1
                        } else {
                            failure = ISOLATED.into();
                        }
                    }
                }
                return Ok(());
            }
            let Ok(mut cmd) = result else { return Ok(()) };
            if cmd["awaitingApproval"] == true {
                if enabled {
                    state::checkpoint(&root, false, 0, &stable, "")?;
                }
                stop(&mut bridge);
                stop(&mut child);
                enabled = false;
                editing = false;
                generation = 0;
                retry_at = None;
                output.lock().unwrap().status = "등록 승인 대기".into();
                return Ok(());
            }
            let next = cmd["generation"].as_u64().ok_or("generation")?;
            if let Some(pem) = cmd["renewedCertificate"].take().as_str() {
                if !cert_name.is_empty()
                    && pem.starts_with("-----BEGIN CERTIFICATE-----")
                    && pem.len() < 8192
                    && fs::read_to_string(&renewed).ok().as_deref() != Some(pem)
                {
                    state::replace(&root, &cert_name, pem.as_bytes())?;
                    broker.retire();
                    broker = broker::Broker::new(&key, control_port, &renewed)?;
                    return Ok(());
                }
            }
            let transfer = cmd["transfer"].take();
            if !runtime::docker() && generation == next && !editing && transfer.is_object() {
                let mode = transfer["mode"].as_str().ok_or("mode")?;
                if mode == "capture"
                    || (mode == "restore" && !enabled && child.is_none() && cmd["running"] == false)
                {
                    archive::transfer(
                        &root,
                        mode,
                        transfer["id"].as_str().ok_or("id")?,
                        &key,
                        &renewed,
                    )?;
                    return Ok(());
                }
            }
            let path = cmd["probePath"].as_str().unwrap_or("");
            if path != probe_path || next != generation {
                missed = 0;
                probe_path = path.to_string();
                probe_code = 0;
                probe_at = Instant::now();
            }
            if next != last_generation {
                last_generation = next;
                retries = 0;
            }
            if generation == next
                && !(child.is_some()
                    && failure.is_empty()
                    && editing != cmd["editorHash"].is_string())
            {
                return Ok(());
            }
            retry_at = None;
            recovered = false;
            if !cmd["running"].as_bool().unwrap_or(false) {
                enabled = false;
                failure.clear();
                generation = next;
                checkpoint_dirty = true;
                if let Err(e) = state::checkpoint(&root, false, next, &stable, "") {
                    eprintln!("중지 상태 저장 실패: {e}")
                } else {
                    checkpoint_dirty = false
                }
                stop(&mut bridge);
                stop(&mut child);
                generation = next;
                editing = false;
                output.lock().unwrap().status = "중지됨".into();
                return Ok(());
            }
            let mut candidate = cmd;
            candidate["unsAlternate"] = json!(stable["unsAlternate"] != true);
            if let Some(o) = candidate.as_object_mut() {
                o.remove("agentUpdate");
            }
            if !candidate["flows"].is_array() {
                candidate["flows"] = fs::read(root.join("flows.json"))
                    .ok()
                    .and_then(|v| serde_json::from_slice(&v).ok())
                    .unwrap_or(json!([]));
            }
            let version = candidate["version"].as_u64().ok_or("version")?;
            // A failed policy switch must not re-open the old egress rules.
            let policy_change = runtime::docker()
                && stable.is_object()
                && stable["network"] != candidate["network"];
            if policy_change {
                stable["network"] = json!({"mode":"isolated","rules":[]});
            }
            let switching = !runtime::docker()
                && stable.is_object()
                && candidate["runtimeRelease"] != stable["runtimeRelease"];
            let backup_id = candidate["runtimeJob"].as_str().unwrap_or("").to_owned();
            let prepared = (|| -> Result<String> {
                isolation::enforce(&candidate, runtime::docker())?;
                if switching
                    || !stable.is_object()
                    || version != stable["version"].as_u64().unwrap_or(0)
                    || candidate["profile"] != stable["profile"]
                {
                    system.refresh_memory();
                    preflight::check(
                        port,
                        child.is_some(),
                        system.available_memory(),
                        fs2::available_space(&root)?,
                        candidate["reserveMiB"].as_u64().unwrap_or(0),
                    )?;
                }
                if !runtime::docker() {
                    bootstrap::prepare(&key, &renewed)?;
                }
                if !runtime::docker() && (switching || candidate["runtimeRelease"].is_object()) {
                    if switching && backup_id.len() != 48 {
                        return Err("런타임 작업 식별자 없음".into());
                    }
                    if fs2::available_space(&root)?
                        < candidate["reserveMiB"]
                            .as_u64()
                            .unwrap_or(0)
                            .saturating_add(512)
                            .saturating_mul(1048576)
                        && switching
                    {
                        return Err("런타임 설치 여유 공간 부족".into());
                    }
                    releases::stage(&candidate, &root, &key, &renewed)?;
                }
                let reserve = candidate["reserveMiB"].as_u64().unwrap_or(0).min(1048576) * 1048576;
                if reserve > 0
                    && version > stable["version"].as_u64().unwrap_or(0)
                    && fs2::available_space(&root)? < reserve
                {
                    return Err("배포 전 최소 디스크 여유 공간 부족".into());
                }
                let name = candidate["profile"].as_str().unwrap_or("");
                if !runtime::docker()
                    && name.starts_with("pkg-")
                    && name.len() == 44
                    && name[4..].bytes().all(|b| b.is_ascii_hexdigit())
                    && !std::path::Path::new("agent/profiles").join(name).exists()
                    && !root.join("approved").join(name).exists()
                {
                    profiles::download(&root, name, &key, &renewed)?;
                }
                let dir = prepare(&candidate, &root, port)?;
                uns::provision(&root,&candidate,&key,&renewed)?;
                if reserve > 0
                    && version > stable["version"].as_u64().unwrap_or(0)
                    && fs2::available_space(&root)? < reserve
                {
                    return Err("설치 후 최소 디스크 여유 공간 부족".into());
                }
                if !runtime::docker() {
                    releases::entry(&candidate, &root)?;
                }
                Ok(dir)
            })();
            generation = next;
            if let Err(e) = prepared {
                if policy_change {
                    stop(&mut bridge);
                    stop(&mut child);
                    editing = false;
                    current = 0;
                    enabled = false;
                    output.lock().unwrap().status = "배포 실패".into();
                }
                failure = format!("v{version} 패키지 준비 실패 · {e}");
                state::event(&root, &mut events, "prepare-failed", version);
                checkpoint_dirty = true;
                return Ok(());
            }
            stop(&mut bridge);
            stop(&mut child);
            output = new_output();
            enabled = true;
            let prepared_image = prepared?;
            let mut backed_up = false;
            let result = (|| -> Result<()> {
                if switching {
                    archive::checkpoint(&root, "backup", &backup_id)?;
                    backed_up = true;
                    state::event(&root, &mut events, "runtime-backup", version);
                }
                launch(
                    &candidate,
                    &root,
                    port,
                    &mut child,
                    &output,
                    &done,
                    &prepared_image,
                )
            })();
            match result {
                Ok(()) => {
                    current = version;
                    editing = candidate["editorHash"].is_string();
                    failure.clear();
                    candidate["editorHash"] = Value::Null;
                    if runtime::docker() {
                        candidate["runtimeImage"] = json!(prepared_image);
                    }
                    candidate["packageInventory"] = if runtime::docker()
                        && candidate["profile"].as_str().is_some_and(|p| !p.is_empty())
                    {
                        fs::read(root.join("image-inventory.json"))
                            .ok()
                            .and_then(|b| serde_json::from_slice(&b).ok())
                            .unwrap_or(Value::Null)
                    } else if !runtime::docker() && !prepared_image.is_empty() {
                        fs::read(std::path::Path::new(&prepared_image).join("inventory.json"))
                            .ok()
                            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                            .unwrap_or(Value::Null)
                    } else {
                        Value::Null
                    };
                    missed = 0;
                    stable = candidate;
                    state::event(&root, &mut events, "deployed", current);
                }
                Err(e) => {
                    stop(&mut bridge);
                    stop(&mut child);
                    editing = false;
                    current = 0;
                    failure = format!("v{version} 실행 실패 · {e}");
                    state::event(&root, &mut events, "launch-failed", version);
                    output.lock().unwrap().status = "배포 실패".into();
                    if done.load(Ordering::SeqCst) {
                        return Ok(());
                    }
                    if stable.is_object() {
                        if backed_up && archive::checkpoint(&root, "restore", &backup_id).is_err() {
                            failure.push_str(" · 데이터 자동 복원 실패");
                            output.lock().unwrap().status = "복원 실패".into();
                            enabled = false;
                            checkpoint_dirty = true;
                            return Ok(());
                        }
                        let dir = prepare(&stable, &root, port)?;
                        output = new_output();
                        if launch(&stable, &root, port, &mut child, &output, &done, &dir).is_ok() {
                            current = stable["version"].as_u64().unwrap_or(0);
                            if failure.starts_with("로컬 복구 실패") {
                                failure.clear();
                            }
                            recovered = true;
                            state::event(&root, &mut events, "recovered", current);
                            failure.push_str(&format!(" · v{current} 복원 완료"));
                        } else {
                            stop(&mut bridge);
                            stop(&mut child);
                            output.lock().unwrap().status = "복원 실패".into();
                        }
                    }
                }
            }
            checkpoint_dirty = true;
            state::checkpoint(&root, enabled, generation, &stable, &failure)?;
            checkpoint_dirty = false;
            Ok(())
        };
        let mut attempt = attempt;
        if let Err(e) = attempt() {
            eprintln!("Agent: {e}")
        }
        thread::sleep(Duration::from_millis(1100))
    }
    stop(&mut bridge);
    stop(&mut child);
    stop(&mut software);
    book.lock().unwrap().flush(&root)?;
    Ok(())
}

fn prepare(cmd: &Value, root: &std::path::Path, port: u16) -> Result<String> {
    let name = cmd["profile"].as_str().unwrap_or("");
    if runtime::docker() {
        return runtime::prepare(root, port, name, cmd["runtimeImage"].as_str());
    }
    if name.is_empty() {
        return Ok(String::new());
    }
    profiles::prepare(cmd, root, name)
}
fn launch(
    cmd: &Value,
    root: &std::path::Path,
    port: u16,
    child: &mut Option<Child>,
    output: &Shared,
    done: &AtomicBool,
    package_dir: &str,
) -> Result<()> {
    let protected = isolation::enforce(cmd, runtime::docker())?;
    state::replace(root, "flows.json", &serde_json::to_vec(&cmd["flows"])?)?;
    let editing = cmd["editorHash"].is_string();
    let mut settings = json!({"uiHost":"127.0.0.1","httpAdminRoot":false,"disableEditor":true,"flowFile":"flows.json","contextStorage":{"default":{"module":"localfilesystem"}}});
    if runtime::docker() {
        if cmd["profile"] == "random" {
            settings["nodesDir"] = json!("/opt/random");
        } else if let Some(name) = cmd["profile"].as_str().filter(|n| !n.is_empty()) {
            settings["nodesDir"] = json!(format!("/opt/profiles/{name}"));
        }
    } else if !package_dir.is_empty() {
        settings["nodesDir"] = json!(package_dir);
    }
    uns::configure(root,cmd,&mut settings,runtime::docker())?;
    if editing {
        settings["httpAdminRoot"] = json!("/editor");
        settings["disableEditor"] = json!(false);
        settings["adminAuth"] = json!({"type":"credentials","users":[{"username":"admin","password":cmd["editorHash"],"permissions":"*"}]});
    }
    if protected {
        isolation::harden(&mut settings);
    }
    let mut p = if runtime::docker() {
        runtime::spawn(root, port, cmd, &settings, package_dir)?
    } else {
        let file = root.join("settings.cjs");
        state::replace(
            root,
            "settings.cjs",
            format!("module.exports={settings}").as_bytes(),
        )?;
        state::replace(root, "parent.cjs", include_bytes!("parent.cjs"))?;
        let mut c = Command::new(bootstrap::node()?);
        c.env_clear()
            .env("HOME", root)
            .env("PATH", env::var("PATH")?)
            .env("LANG", "C");
        if let Some(vars) = cmd["env"].as_object() {
            for (k, v) in vars {
                if k.starts_with("FLOW_") {
                    c.env(k, v.as_str().ok_or("env")?);
                }
            }
        }
        c.arg("--require")
            .arg(root.join("parent.cjs"))
            .arg(releases::entry(cmd, root)?)
            .arg("--userDir")
            .arg(root)
            .arg("--settings")
            .arg(file)
            .arg("--port")
            .arg(port.to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?
    };
    output.lock().unwrap().status = "시작 중".into();
    collect(p.stdout.take().unwrap(), output.clone(), true);
    collect(p.stderr.take().unwrap(), output.clone(), false);
    *child = Some(p);

    for _ in 0..200 {
        if done.load(Ordering::SeqCst) {
            return Err("종료".into());
        }
        if child.as_mut().unwrap().try_wait()?.is_some() {
            return Err("프로세스 종료".into());
        }
        {
            let state = output.lock().unwrap();
            if state
                .logs
                .iter()
                .any(|s| s.contains("Waiting for missing types"))
            {
                return Err("필수 노드 누락".into());
            }
            if state.status == "실행 중" {
                drop(state);
                health::verify(port, cmd["healthPath"].as_str().unwrap_or(""), done)?;
                if child.as_mut().unwrap().try_wait()?.is_some() {
                    return Err("상태 확인 중 프로세스 종료".into());
                }
                return Ok(());
            }
        }
        thread::sleep(Duration::from_millis(100));
    }
    Err("기동 시간 초과".into())
}
