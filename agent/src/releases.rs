use super::{env, instances, Command, Result, Value};
use std::path::{Path, PathBuf};

pub fn entry(cmd: &Value, root: &Path) -> Result<PathBuf> {
    let target = &cmd["runtimeRelease"];
    if target.is_null() {
        return instances::entry();
    }
    let sha = target["sha256"].as_str().ok_or("runtime digest")?;
    if sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("런타임 해시 오류".into());
    }
    let home = root
        .join("runtimes")
        .join(sha)
        .join("node_modules/node-red");
    let version = instances::version(&home)?;
    if target["version"] != version
        || env::var("NODE_RED_EXPECTED_VERSION").is_ok_and(|expected| expected != version)
    {
        return Err("승인한 런타임 버전과 다릅니다".into());
    }
    Ok(home.join("red.js").canonicalize()?)
}
use super::{bootstrap, control, fs, json};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256, Sha512};
use wait_timeout::ChildExt;
pub fn npm(folder: &Path, offline: bool, release: bool) -> Result<()> {
    let mut c = if bootstrap::home()?.is_some() {
        let node = bootstrap::node()?;
        let mut c = Command::new(&node);
        c.arg(
            node.parent()
                .unwrap()
                .join("node_modules/npm/bin/npm-cli.js"),
        );
        c
    } else if cfg!(windows) {
        let mut c = Command::new("node");
        c.arg(env::current_dir()?.join("bin/node_modules/npm/bin/npm-cli.js"));
        c
    } else {
        Command::new("npm")
    };
    c.env_clear()
        .env("PATH", env::var_os("PATH").unwrap_or_default())
        .env("HOME", folder)
        .current_dir(folder)
        .args([
            "ci",
            "--ignore-scripts",
            "--engine-strict",
            "--omit=dev",
            "--no-audit",
            "--no-fund",
        ])
        .stdout(std::process::Stdio::null());
    if let Some(v) = env::var_os("SystemRoot") {
        c.env("SystemRoot", v);
    }
    if offline {
        c.args(["--offline", "--cache"]).arg(folder.join(".cache"));
    }
    if release {
        c.arg("--no-bin-links");
    }
    let mut proc = c.spawn()?;
    match proc.wait_timeout(std::time::Duration::from_secs(if release {
        180
    } else {
        90
    }))? {
        Some(s) if s.success() => Ok(()),
        Some(_) => Err("npm ci 실패".into()),
        None => {
            let _ = proc.kill();
            proc.wait()?;
            Err("npm 시간 초과".into())
        }
    }
}
pub fn validate_path(k: &str) -> bool {
    k.starts_with("node_modules/")
        && k.split('/').all(|s| {
            !s.is_empty()
                && s != "."
                && s != ".."
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-@".contains(&b))
        })
}
pub fn stage(cmd: &Value, root: &Path, key: &str, renewed: &Path) -> Result<()> {
    let t = &cmd["runtimeRelease"];
    if t.is_null() {
        entry(cmd, root)?;
        return Ok(());
    }
    let sha = t["sha256"].as_str().ok_or("digest")?;
    if !control::valid(sha, 64) || !t["version"].is_string() {
        return Err("runtime digest".into());
    }
    let dir = root.join("runtimes");
    fs::create_dir_all(&dir)?;
    let dest = dir.join(sha);
    if !dest.try_exists()? {
        let file = env::var_os("FLOW_RUNTIME_INBOX")
            .map(PathBuf::from)
            .unwrap_or_else(|| root.join("inbox"))
            .join(format!("{sha}.nrpack"));
        let bytes = if file.try_exists()? {
            if file.metadata()?.len() > 134217728 {
                return Err("runtime size".into());
            }
            fs::read(file)?
        } else {
            control::post(
                key,
                renewed,
                "/runtime-release",
                &json!({"job":sha,"phase":"runtime"}),
                134217728,
            )?
        };
        if format!("{:x}", Sha256::digest(&bytes)) != sha {
            return Err("런타임 SHA-256 불일치".into());
        }
        let p: Value = serde_json::from_slice(&bytes)?;
        drop(bytes);
        let lock = &p["lock"];
        if lock["lockfileVersion"] != 3
            || p["pkg"]["dependencies"]["node-red"] != t["version"]
            || lock["packages"]["node_modules/node-red"]["version"] != t["version"]
        {
            return Err("버전 불일치".into());
        }
        let stage = tempfile::tempdir_in(&dir)?;
        let base = stage.path();
        for (k, m) in lock["packages"].as_object().ok_or("packages")? {
            if k.is_empty() {
                continue;
            }
            if !validate_path(k) || m["link"] == true {
                return Err("package path".into());
            }
            if m["inBundle"] == true {
                continue;
            }
            let integrity = m["integrity"].as_str().ok_or("integrity")?;
            let file = format!("{:x}.tgz", Sha256::digest(integrity));
            if m["resolved"] != format!("file:{file}") {
                return Err("external package".into());
            }
            let b = STANDARD.decode(p["files"][&file].as_str().ok_or("package")?)?;
            if format!("sha512-{}", STANDARD.encode(Sha512::digest(&b))) != integrity {
                return Err("의존성 검증 실패".into());
            }
            fs::write(base.join(file), b)?;
        }
        fs::write(base.join("package.json"), serde_json::to_vec(&p["pkg"])?)?;
        fs::write(base.join("package-lock.json"), serde_json::to_vec(lock)?)?;
        npm(base, true, true)?;
        if instances::version(&base.join("node_modules/node-red"))? != t["version"] {
            return Err("버전 불일치".into());
        }
        for f in fs::read_dir(base)? {
            let p = f?.path();
            if p.extension().is_some_and(|x| x == "tgz") {
                fs::remove_file(p)?;
            }
        }
        if base.join(".cache").exists() {
            fs::remove_dir_all(base.join(".cache"))?
        }
        fs::rename(base, dest)?;
    }
    entry(cmd, root)?;
    Ok(())
}
