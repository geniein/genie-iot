use super::*;
use sha2::{Digest, Sha256};
use std::{
    io::Write,
    net::{TcpListener, TcpStream},
    path::Path,
};
use wait_timeout::ChildExt;
pub fn cli(args: &[&str]) -> Result<String> {
    let mut p = Command::new("docker")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut reader = p.stdout.take().unwrap();
    let handle = thread::spawn(move || {
        let mut b = vec![];
        reader
            .by_ref()
            .take(4 * 1024 * 1024)
            .read_to_end(&mut b)
            .map(|_| b)
    });
    let status = p.wait_timeout(Duration::from_secs(10))?;
    if status.is_none() {
        let _ = p.kill();
        p.wait()?;
    }
    if !status.is_some_and(|s| s.success()) {
        return Err(format!("Docker {} failed", args[0]).into());
    }
    Ok(
        String::from_utf8(handle.join().map_err(|_| "docker output")??)?
            .trim()
            .into(),
    )
}
struct Owner {
    label: String,
    name: String,
}
impl Owner {
    fn clean(&self) -> Result<()> {
        for suffix in ["", "-guard"] {
            let id = cli(&[
                "ps",
                "-aq",
                "--no-trunc",
                "--filter",
                &format!("name=^/{}{suffix}$", self.name),
                "--filter",
                &format!("label={}", self.label),
            ])?;
            if control::valid(&id, 64) {
                cli(&["rm", "-f", &id])?;
            }
        }
        Ok(())
    }
    fn network(&self, v: &Value) -> Result<String> {
        if v.is_null() || v["mode"] == "isolated" {
            return Ok("none".into());
        }
        if v["mode"] == "bridge" {
            return Ok("bridge".into());
        }
        if v["mode"] != "restricted"
            || !v["rules"]
                .as_array()
                .is_some_and(|a| (1..=32).contains(&a.len()))
        {
            return Err("network policy".into());
        }
        let guard = cli(&[
            "run",
            "-d",
            "--rm",
            "--pull=never",
            "--name",
            &format!("{}-guard", self.name),
            "--label",
            &self.label,
            "--network",
            "bridge",
            "--read-only",
            "--cap-drop",
            "ALL",
            "--cap-add",
            "NET_ADMIN",
            "--security-opt",
            "no-new-privileges",
            "--pids-limit",
            "32",
            "--memory",
            "96m",
            "-e",
            &format!("TCP_ALLOW={}", v["rules"]),
            "flow-network:1",
        ])?;
        for _ in 0..15 {
            if cli(&["logs", &guard])? == "READY" {
                return Ok(format!("container:{guard}"));
            }
            thread::sleep(Duration::from_millis(100))
        }
        Err("network guard".into())
    }
}
impl Drop for Owner {
    fn drop(&mut self) {
        let _ = self.clean();
    }
}
fn relay(mut tcp: TcpStream, name: &str) -> Result<()> {
    tcp.set_nonblocking(false)?;
    let mut p=Command::new("docker").args(["exec","-i",name,"node","-e",r#"const s=require("net").connect(1880,"127.0.0.1");s.on("error",()=>process.exit(1));s.on("close",()=>process.exit());process.stdin.pipe(s).pipe(process.stdout)"#]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let mut read = tcp.try_clone()?;
    let mut input = p.stdin.take().unwrap();
    thread::spawn(move || {
        let _ = std::io::copy(&mut read, &mut input);
    });
    let _ = std::io::copy(p.stdout.as_mut().unwrap(), &mut tcp);
    let _ = tcp.shutdown(std::net::Shutdown::Both);
    let _ = p.kill();
    p.wait()?;
    Ok(())
}
fn stats(root: &Path, name: &str) -> Result<()> {
    let s: Value = serde_json::from_str(&cli(&[
        "stats",
        "--no-stream",
        "--format",
        "{{json .}}",
        name,
    ])?)?;
    let n = |k: &str| s[k].as_str()?.trim_end_matches('%').parse::<f64>().ok();
    state::replace(
        root,
        "runtime-stats.json",
        &serde_json::to_vec(
            &json!({"container":s["ID"],"cpu":n("CPUPerc"),"ram":n("MemPerc"),"pids":n("PIDs")}),
        )?,
    )
}
fn check(root: &Path, image: &str) -> Result<()> {
    let profile = env::var("RUNTIME_PROFILE").unwrap_or_default();
    if !profile.is_empty() {
        if profile.len() > 48
            || !profile
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
        {
            return Err("profile".into());
        }
        let dir = if profile == "random" {
            "/opt/random".into()
        } else {
            format!("/opt/profiles/{profile}")
        };
        let js = r#"const fs=require("fs"),read=p=>JSON.parse(fs.readFileSync(process.argv[1]+"/"+p));console.log(JSON.stringify(Object.entries(read("package-lock.json").packages).filter(([k])=>k).flatMap(([k,m])=>{if(m.optional&&!fs.existsSync(process.argv[1]+"/"+k))return [];const p=read(k+"/package.json");if(p.version!==m.version)throw Error("version");return [{name:p.name,version:p.version,license:typeof p.license==="string"?p.license:"UNKNOWN"}]}).slice(0,200)))"#;
        let list = cli(&[
            "run",
            "--rm",
            "--pull=never",
            "--network",
            "none",
            "--read-only",
            "--cap-drop",
            "ALL",
            "--user",
            "1000:1000",
            "--memory",
            "128m",
            "--pids-limit",
            "16",
            "--entrypoint",
            "node",
            image,
            "-e",
            js,
            &dir,
        ])?;
        state::replace(root, "image-inventory.json", list.as_bytes())?;
    }
    println!("{image}");
    Ok(())
}
pub fn run(done: Arc<AtomicBool>) -> Result<()> {
    let args: Vec<_> = env::args().collect();
    if args.len() < 5 {
        return Err("arguments".into());
    }
    let port: u16 = args[2].parse()?;
    if port < 1024 {
        return Err("port".into());
    }
    let (cpu, mem) = match &*args[3] {
        "small" => ("0.5", "512m"),
        "medium" => ("1", "1g"),
        "large" => ("2", "2g"),
        _ => return Err("size".into()),
    };
    let mode = &args[4];
    let pin = if mode == "check" {
        args.get(5)
    } else {
        Some(mode)
    };
    let valid = |s: &str| {
        s.strip_prefix("sha256:")
            .is_some_and(|v| control::valid(v, 64))
    };
    if pin.is_some_and(|p| !valid(p)) {
        return Err("image".into());
    }
    let image = cli(&[
        "image",
        "inspect",
        "--format",
        "{{.Id}}",
        pin.map(String::as_str)
            .unwrap_or("flow-platform-runtime:0.7"),
    ])?;
    if !valid(&image) || pin.is_some_and(|v| v != &image) {
        return Err("runtime image".into());
    }
    let root = env::var("RUNTIME_STATE")?;
    let root = Path::new(&root);
    if mode == "check" {
        return check(root, &image);
    }
    let mut line = String::new();
    std::io::stdin().lock().take(4000001).read_line(&mut line)?;
    let cfg: Value = serde_json::from_str(&line)?;
    if line.len() > 4000000
        || !cfg["flows"].is_array()
        || !cfg["env"].as_object().is_some_and(|o| {
            o.keys().all(|k| {
                k.starts_with("FLOW_")
                    && k.len() > 5
                    && k.bytes()
                        .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
            })
        })
    {
        return Err("configuration".into());
    }
    let flag = done.clone();
    thread::spawn(move || {
        let _ = std::io::stdin().read(&mut [0]);
        flag.store(true, Ordering::SeqCst);
    });
    let id = format!("{:x}", Sha256::digest(root.to_str().ok_or("root")?));
    let name = format!("fp-red-{}", &id[..24]);
    let label = format!("io.flowplatform.owner={id}");
    let volume = if cfg["volumeId"].is_null() {
        format!("{name}-data")
    } else {
        let v = cfg["volumeId"]
            .as_str()
            .filter(|v| control::valid(v, 48))
            .ok_or("volume")?;
        let vol = format!("fp-data-{v}");
        cli(&["volume", "inspect", &vol])?;
        vol
    };
    let owner = Owner {
        name: name.clone(),
        label: label.clone(),
    };
    owner.clean()?;
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    listener.set_nonblocking(true)?;
    let net = owner.network(&cfg["network"])?;
    let _ = fs::remove_file(root.join("runtime-stats.json"));
    let mut child = Command::new("docker")
        .args([
            "run",
            "--rm",
            "--pull=never",
            "--init",
            "-i",
            "--name",
            &name,
            "--label",
            &label,
            "--read-only",
            "--user",
            "1000:1000",
            "--network",
            &net,
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges",
            "--cpus",
            cpu,
            "--memory",
            mem,
            "--memory-swap",
            mem,
            "--pids-limit",
            "128",
            "--tmpfs",
            "/tmp:rw,nosuid,nodev,size=64m,mode=1777",
            "--mount",
            &format!("type=volume,source={volume},target=/data"),
            "--log-opt",
            "max-size=5m",
            "--log-opt",
            "max-file=2",
            &image,
        ])
        .stdin(Stdio::piped())
        .spawn()?;
    writeln!(child.stdin.as_mut().unwrap(), "{cfg}")?;
    let mut last = Instant::now();
    let mut sample = last;
    let mut connections = Vec::new();
    while !done.load(Ordering::SeqCst) && child.try_wait()?.is_none() {
        if let Ok((tcp, _)) = listener.accept() {
            connections.retain(|t: &thread::JoinHandle<()>| !t.is_finished());
            if connections.len() < 32 {
                let name = name.clone();
                connections.push(thread::spawn(move || {
                    let _ = relay(tcp, &name);
                }));
            }
        }
        if sample.elapsed().as_secs() >= 10 {
            sample = Instant::now();
            if let Some(guard) = net.strip_prefix("container:") {
                if cli(&["inspect", "-f", "{{.State.Running}}", guard])
                    .as_deref()
                    .ok()
                    != Some("true")
                {
                    eprintln!("Network guard unavailable; stopping runtime");
                    break;
                }
            }
            let dir = root.to_owned();
            let n = name.clone();
            thread::spawn(move || {
                let _ = stats(&dir, &n);
            });
        }
        if cfg["settings"]["disableEditor"] == false && last.elapsed().as_millis() > 1800 {
            last = Instant::now();
            if let Ok(b) = cli(&["exec", &name, "cat", "/data/flows.json"]) {
                if b.len() <= 1000000
                    && serde_json::from_str::<Value>(&b).is_ok_and(|v| v.is_array())
                {
                    state::replace(root, "flows.json", b.as_bytes())?
                }
            }
        }
        thread::sleep(Duration::from_millis(10));
    }
    drop(child.stdin.take());
    if child.wait_timeout(Duration::from_secs(2))?.is_none() {
        let _ = child.kill();
        child.wait()?;
    }
    Ok(())
}
