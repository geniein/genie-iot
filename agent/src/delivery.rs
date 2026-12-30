use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use ed25519_dalek::{pkcs8::DecodePublicKey, Signature, VerifyingKey};
use sha2::{Digest, Sha256};
use std::{
    io::Write,
    path::{Path, PathBuf},
};
const CHUNK: u64 = 4194304;
pub fn digest(b: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(b))
}
pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub fn name(s: &str) -> bool {
    (1..=40).contains(&s.len())
        && s.as_bytes()[0].is_ascii_lowercase()
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
pub fn variables(rule: &Value) -> Result<Vec<(String, String)>> {
    let mut vars = vec![];
    if !rule["environment"].is_null() {
        for (k, v) in rule["environment"].as_object().ok_or("environment")? {
            let v = v.as_str().ok_or("value")?;
            if vars.len() >= 64
                || !k.starts_with("APP_")
                || !(5..=64).contains(&k.len())
                || !k
                    .bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
                || v.len() > 4096
                || v.contains('\0')
            {
                return Err("app environment".into());
            }
            vars.push((k.clone(), v.into()));
        }
    }
    Ok(vars)
}
fn verify(policy: &Value, p: &Value, b: &Value) -> Result<()> {
    let m = &b["manifest"];
    let payload = serde_json::to_vec(m)?;
    let key = VerifyingKey::from_public_key_pem(policy["publicKey"].as_str().ok_or("public key")?)?;
    key.verify_strict(
        &payload,
        &Signature::from_slice(&STANDARD.decode(b["signature"].as_str().ok_or("signature")?)?)?,
    )?;
    let app = p["app"].as_str().filter(|s| name(s)).ok_or("app")?;
    let rule = &policy["apps"][app];
    let (os, arch) = supervisor::platform();
    let host = m["runtime"] == "host";
    let size = m["size"].as_u64().ok_or("size")?;
    if !matches!(
        m["runtime"].as_str(),
        Some("node" | "python" | "dotnet" | "java" | "native" | "host")
    ) || m["app"] != app
        || m["version"] != p["version"]
        || m["sha256"] != p["sha256"]
        || m["arch"] != arch
        || m["runtime"] != rule["runtime"]
        || !(1..=4294967296).contains(&size)
        || payload.len() > 524288
    {
        return Err("target mismatch".into());
    }
    variables(rule)?;
    if p["approval"].is_null() {
        if host || size > 8388608 || m["format"] != "flow-linux-v1" {
            return Err("format".into());
        }
        let bytes = decode(b)?;
        if bytes.len() as u64 != size || digest(&bytes) != m["sha256"] {
            return Err("digest".into());
        }
        return Ok(());
    }
    if m["format"] != "flow-release-v2"
        || digest(payload) != p["approval"]
        || m["platform"] != if host { os } else { "linux" }
        || host
            && !rule["approvals"]
                .as_array()
                .is_some_and(|a| a.contains(&p["approval"]))
    {
        return Err("approval".into());
    }
    let chunks = m["chunks"].as_array().ok_or("chunks")?;
    if chunks.len() as u64 != size.div_ceil(CHUNK)
        || chunks
            .iter()
            .any(|c| !control::valid(c.as_str().unwrap_or(""), 64))
    {
        return Err("chunks".into());
    }
    let files = m["files"].as_array().ok_or("files")?;
    let mut names = std::collections::HashSet::new();
    let mut total = 0;
    let mut entry = false;
    let reserved = regex::Regex::new(r"(?i)^(con|nul|prn|aux|com[0-9]|lpt[0-9])(\.|$)")?;
    for f in files {
        let n = f["name"].as_str().ok_or("name")?;
        if n.len() > 220
            || !names.insert(n.to_ascii_lowercase())
            || n.split('/').any(|s| {
                s.is_empty()
                    || s.starts_with(['.', '-'])
                    || s.ends_with('.')
                    || reserved.is_match(s)
                    || !s
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
            })
        {
            return Err("path".into());
        }
        let len = f["size"].as_u64().filter(|v| *v <= size).ok_or("size")?;
        total += len;
        if len > 0 && m["entry"] == n {
            entry = true;
            if os == "win32" && host && !n.to_lowercase().ends_with(".exe") {
                return Err("exe".into());
            }
        }
    }
    if !entry || total != size || files.len() > 2048 {
        return Err("files".into());
    }
    Ok(())
}
fn decode(v: &Value) -> Result<Vec<u8>> {
    Ok(STANDARD.decode(v["data"].as_str().ok_or("data")?)?)
}
pub struct Context {
    pub root: PathBuf,
    pub policy: Value,
    pub token: String,
    pub renewed: PathBuf,
}
impl Context {
    pub fn post(&self, job: &Value, entries: Value) -> Result<Value> {
        Ok(serde_json::from_slice(&control::post(
            &self.token,
            &self.renewed,
            "/software-sync",
            &json!({"phase":"software","job":job,"entries":entries}),
            36 * 1024 * 1024,
        )?)?)
    }
}
#[derive(Default)]
pub struct Download {
    pub bundle: Value,
    pub index: usize,
    pub bytes: u64,
    pub next: u64,
    pub tries: u32,
    pub rate: u64,
}
impl Download {
    pub fn progress(&self, p: &Value) -> Value {
        json!({"revision":p["revision"],"status":if self.tries>=6{"failed"}else{"recovering"},"transfer":{"bytes":self.bytes,"total":self.bundle["manifest"]["size"],"rate":self.rate,"tries":self.tries}})
    }
    pub fn prepare(&mut self, c: &Context, p: &Value, online: bool) -> Result<bool> {
        if self.bundle.is_null() {
            if !online {
                return Err("offline".into());
            }
            self.bundle = c.post(&p["target"], Value::Null)?;
        }
        verify(&c.policy, p, &self.bundle)?;
        if p["approval"].is_null() {
            return Ok(true);
        }
        let m = &self.bundle["manifest"];
        let size = m["size"].as_u64().unwrap();
        let dir = c
            .root
            .join("transfer")
            .join(p["approval"].as_str().unwrap());
        fs::create_dir_all(&dir)?;
        let now_ms = now();
        while self.bytes < size {
            let n = self.index;
            let name = n.to_string();
            let path = dir.join(&name);
            let check = |b: &[u8]| {
                b.len() as u64 == CHUNK.min(size - self.bytes) && digest(b) == m["chunks"][n]
            };
            let mut fetched = false;
            let bytes = if let Some(bytes) = path
                .symlink_metadata()
                .ok()
                .filter(|s| s.is_file() && s.len() <= CHUNK)
                .and_then(|_| fs::read(&path).ok())
                .filter(|b| check(b))
            {
                bytes
            } else {
                if !online || fs2::available_space(&dir)? < size - self.bytes + 134217728 {
                    return Err("cache".into());
                }
                let b = decode(&c.post(&p["target"], json!({"index":n}))?)?;
                if !check(&b) {
                    return Err("chunk".into());
                }
                state::replace(&dir, &name, &b)?;
                fetched = true;
                b
            };
            self.bytes += bytes.len() as u64;
            self.index += 1;
            if fetched {
                self.rate = bytes.len() as u64 * 1000 / (now() - now_ms).max(1);
                if let Some(limit) = c.policy["downloadKiBps"].as_u64().filter(|x| *x > 0) {
                    self.next = now_ms + bytes.len() as u64 * 1000 / limit / 1024;
                }
                break;
            }
        }
        Ok(self.bytes == size)
    }
}
pub fn materialize(c: &Context, p: &Value, b: &Value, dir: &Path) -> Result<PathBuf> {
    verify(&c.policy, p, b)?;
    let m = &b["manifest"];
    if p["approval"].is_null() {
        let f = dir.join("app");
        control::write(&f, &decode(b)?)?;
        mode(&f, 0o555)?;
        return Ok(f);
    }
    let cache = c
        .root
        .join("transfer")
        .join(p["approval"].as_str().ok_or("approval")?);
    if fs2::available_space(dir)? < m["size"].as_u64().unwrap() + 134217728 {
        return Err("space".into());
    }
    let mut hash = Sha256::new();
    let mut buf = vec![];
    let mut pos = 0;
    let mut index = 0;
    for f in m["files"].as_array().unwrap() {
        let file = dir.join(f["name"].as_str().unwrap());
        let parent = file.parent().unwrap();
        fs::create_dir_all(parent)?;
        if m["runtime"] != "host" {
            for d in parent.ancestors() {
                mode(d, 0o755)?;
                if d == dir {
                    break;
                }
            }
        }
        let mut out = fs::File::create_new(&file)?;
        let mut left = f["size"].as_u64().unwrap();
        while left > 0 {
            if pos == buf.len() {
                let part = cache.join(index.to_string());
                if !part.symlink_metadata()?.is_file() || part.metadata()?.len() > CHUNK {
                    return Err("chunk".into());
                }
                buf = fs::read(part)?;
                if buf.is_empty() || digest(&buf) != m["chunks"][index] {
                    return Err("integrity".into());
                }
                hash.update(&buf);
                pos = 0;
                index += 1;
            }
            let n = (buf.len() - pos).min(left as usize);
            out.write_all(&buf[pos..pos + n])?;
            left -= n as u64;
            pos += n;
        }
        out.sync_all()?;
        mode(
            &file,
            if f["name"] == m["entry"] {
                0o555
            } else {
                0o444
            },
        )?;
    }
    if format!("{:x}", hash.finalize()) != m["sha256"] {
        return Err("digest".into());
    }
    Ok(dir.join(m["entry"].as_str().unwrap()))
}
pub fn mode(_f: &Path, _mode: u32) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(_f, fs::Permissions::from_mode(_mode))?;
    }
    Ok(())
}
