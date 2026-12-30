use super::{env, fs, json, Result, Value};
use p256::{
    elliptic_curve::rand_core::OsRng,
    pkcs8::{EncodePrivateKey, EncodePublicKey, LineEnding},
    SecretKey,
};
use reqwest::blocking::Client;
use std::{
    io::{Read, Write},
    path::Path,
    time::Duration,
};
use x509_parser::prelude::*;

pub fn write(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut o = fs::OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let mut f = o.write(true).create_new(true).open(path)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    Ok(())
}
pub fn valid(s: &str, n: usize) -> bool {
    s.len() == n
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
pub fn host(s: &str) -> bool {
    s.len() <= 253
        && s.split('.').all(|p| {
            (1..=63).contains(&p.len())
                && !p.starts_with('-')
                && !p.ends_with('-')
                && p.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
}
pub fn cert_expiry(p: &Path) -> Result<i64> {
    let b = fs::read(p)?;
    let (_, pem) = parse_x509_pem(&b)?;
    let c = pem.parse_x509()?;
    Ok(c.validity().not_after.timestamp() * 1000)
}
fn client(ca: Option<&[u8]>, renewed: Option<&Path>, seconds: u64) -> Result<Client> {
    let mut c = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(seconds));
    if let Some(b) = ca {
        c = c
            .tls_built_in_root_certs(false)
            .add_root_certificate(reqwest::Certificate::from_pem(b)?);
    }
    if let Some(p) = renewed {
        if let Ok(cert) = env::var("DEVICE_CERT") {
            let mut data = fs::read(if p.is_file() { p } else { Path::new(&cert) })?;
            data.push(b'\n');
            data.extend(fs::read(env::var("DEVICE_KEY")?)?);
            c = c.identity(reqwest::Identity::from_pem(&data)?);
        }
    }
    Ok(c.build()?)
}
pub fn post(token: &str, renewed: &Path, path: &str, body: &Value, max: u64) -> Result<Vec<u8>> {
    let remote = env::var("MQTT_HOST").ok();
    let (base, ca) = if let Some(h) = remote {
        if !host(&h) {
            return Err("invalid host".into());
        }
        (
            format!("https://{h}:{}", port("EDITOR_TLS_PORT", 9443)?),
            env::var("MQTT_CA").ok().map(fs::read).transpose()?,
        )
    } else {
        (format!("http://127.0.0.1:{}", port("PORT", 3100)?), None)
    };
    let c = client(
        ca.as_deref(),
        Some(renewed),
        if matches!(path, "/runtime-release" | "/runtime-bootstrap") {
            180
        } else {
            30
        },
    )?;
    let r = c
        .post(format!("{base}{path}"))
        .bearer_auth(token)
        .json(body)
        .send()?;
    read(r, max)
}
fn read(r: reqwest::blocking::Response, max: u64) -> Result<Vec<u8>> {
    if r.status() != 200 {
        return Err(format!("HTTP {}", r.status()).into());
    }
    let mut data = vec![];
    r.take(max + 1).read_to_end(&mut data)?;
    if data.len() as u64 > max {
        return Err("size limit".into());
    }
    Ok(data)
}
pub fn port(k: &str, d: u16) -> Result<u16> {
    Ok(env::var(k).unwrap_or(d.to_string()).parse()?)
}
fn registration(input: &str) -> Result<(&str, &str)> {
    let mut lines = input.lines();
    let mut h = lines.next().unwrap_or("");
    let mut code = lines.next().unwrap_or("");
    if code.is_empty() && h.starts_with("FP1:") {
        code = h;
        h = "";
    }
    if let Some(rest) = code.strip_prefix("FP1:") {
        let (server, secret) = rest.split_once(':').ok_or("설치 키 오류")?;
        if !h.is_empty() && h != server {
            return Err("서버 불일치".into());
        }
        h = server;
        code = secret;
    }
    if !host(h) || !valid(code, 48) || lines.next().is_some() {
        return Err("서버 또는 설치 키 오류".into());
    }
    Ok((h, code))
}
pub fn enroll() -> Result<()> {
    use p256::pkcs8::DecodePrivateKey;
    let args: Vec<_> = env::args().collect();
    let external = args[1] == "--enroll-dir";
    let renew = external && args.get(5).is_some_and(|x| x == "renew");
    let dir = if external {
        Path::new(args.get(2).ok_or("config directory")?)
    } else {
        Path::new("config")
    };
    let h = if external {
        args.get(3).ok_or("host")?.as_str()
    } else {
        ""
    };
    let port = if let Some(p) = args.get(4) {
        p.parse::<u16>()?
    } else {
        port("EDITOR_TLS_PORT", 9443)?
    };
    let input = if renew {
        format!(
            "{h}\n{}",
            fs::read_to_string(dir.join("device.token"))?.trim()
        )
    } else {
        let mut input = String::new();
        std::io::stdin().take(1024).read_to_string(&mut input)?;
        if external {
            format!("{h}\n{}", input.trim())
        } else {
            input
        }
    };
    let (h, code) = registration(&input)?;
    let names = ["device.key", "device.token", "device.pem"];
    if !renew
        && ((!external && dir.try_exists()?)
            || names
                .iter()
                .any(|n| dir.join(n).exists() || dir.join(n).is_symlink()))
    {
        return Err("기존 등록 정보 확인 필요".into());
    }
    let stage = tempfile::Builder::new()
        .prefix(".enroll-")
        .tempdir_in(if external { dir } else { Path::new(".") })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(stage.path(), fs::Permissions::from_mode(0o700))?;
    }
    let save = |k: &str, b: &[u8]| write(&stage.path().join(k), b);
    let ca = fs::read(if external {
        dir.join("ca.pem")
    } else {
        "ca.pem".into()
    })?;
    save("host", h.as_bytes())?;
    save("ca.pem", &ca)?;
    let key = if renew {
        SecretKey::from_pkcs8_pem(&fs::read_to_string(dir.join("device.key"))?)?
    } else {
        SecretKey::random(&mut OsRng)
    };
    if renew {
        env::set_var("DEVICE_CERT", dir.join("device.pem"));
        env::set_var("DEVICE_KEY", dir.join("device.key"));
    }
    save("device.key", key.to_pkcs8_pem(LineEnding::LF)?.as_bytes())?;
    let public = key.public_key();
    let response = client(Some(&ca), renew.then_some(dir), 12)?
        .post(format!("https://{h}:{port}/enroll"))
        .bearer_auth(code)
        .json(&json!({"publicKey":public.to_public_key_pem(LineEnding::LF)?,"renew":renew}))
        .send()?;
    let v: Value = serde_json::from_slice(&read(response, 65536)?)?;
    let cert = v["cert"].as_str().ok_or("certificate")?.as_bytes();
    let secret = if renew {
        code
    } else {
        v["secret"].as_str().ok_or("secret")?
    };
    let (_, pem) = parse_x509_pem(cert)?;
    let leaf = pem.parse_x509()?;
    let (_, issuer) = parse_x509_pem(&ca)?;
    leaf.verify_signature(Some(issuer.parse_x509()?.public_key()))?;
    if !leaf.validity().is_valid()
        || leaf.public_key().raw != public.to_public_key_der()?.as_bytes()
        || !valid(secret, 48)
    {
        return Err("잘못된 장치 인증서".into());
    }
    save("device.pem", cert)?;
    save("device.token", secret.as_bytes())?;
    if renew {
        fs::rename(stage.path().join("device.pem"), dir.join("device.pem"))?;
    } else if external {
        for k in names {
            fs::hard_link(stage.path().join(k), dir.join(k))?;
        }
    } else {
        fs::rename(stage.path(), dir)?;
    }
    println!("등록 완료 {}", v["id"]);
    Ok(())
}
pub fn configure() -> Result<()> {
    let dir = env::current_dir()?.join("config");
    let h = fs::read_to_string(dir.join("host"))?;
    if !host(h.trim()) {
        return Err("서버 주소 오류".into());
    }
    env::set_var("MQTT_HOST", h.trim());
    for (k, file) in [
        ("MQTT_CA", "ca.pem"),
        ("DEVICE_CERT", "device.pem"),
        ("DEVICE_KEY", "device.key"),
        ("DEVICE_TOKEN_FILE", "device.token"),
    ] {
        let p = dir.join(file);
        if !p.is_file() {
            return Err(format!("{file} 누락").into());
        }
        env::set_var(k, p);
    }
    if env::var_os("STATE").is_none() {
        #[cfg(windows)]
        env::set_var(
            "STATE",
            std::path::PathBuf::from(env::var_os("ProgramData").ok_or("ProgramData")?)
                .join("FlowAgent"),
        );
        #[cfg(not(windows))]
        env::set_var("STATE", "/var/lib/flow-agent");
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn codes() {
        let k = "a".repeat(48);
        let key = format!("FP1:site.local:{k}");
        assert!(registration(&key).is_ok());
        assert!(registration(&format!("other\n{key}")).is_err());
        assert!(registration(&format!("\r\n{key}\r\n")).is_ok());
        assert!(!host("x/y"));
        assert!(!host("x:9"));
    }
}
