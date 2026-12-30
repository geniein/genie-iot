use super::{env, json, Command, Result, Value};
use std::{
    io::Write,
    path::Path,
    process::{Child, Stdio},
};
pub fn docker() -> bool {
    env::var("RUNTIME_DRIVER").as_deref() == Ok("docker")
}
pub fn size(cmd: &Value) -> String {
    if let Some(v) = cmd["runtimeSize"].as_str() {
        return v.to_owned();
    }
    env::var("RUNTIME_SIZE").unwrap_or_else(|_| "small".into())
}
fn manager(root: &Path, port: u16, mode: &str, size: &str) -> Result<Command> {
    let mut c = Command::new(env::current_exe()?);
    c.env_clear()
        .arg("--container")
        .arg(port.to_string())
        .arg(size)
        .arg(mode)
        .env("RUNTIME_STATE", root);
    for k in [
        "PATH",
        "HOME",
        "DOCKER_HOST",
        "DOCKER_CONTEXT",
        "DOCKER_CONFIG",
        "XDG_RUNTIME_DIR",
    ] {
        if let Some(v) = env::var_os(k) {
            c.env(k, v);
        }
    }
    Ok(c)
}
pub fn prepare(root: &Path, port: u16, name: &str, pinned: Option<&str>) -> Result<String> {
    if name.len() > 48
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        return Err("런타임 이미지에 없는 패키지 프로필".into());
    }
    let output = manager(root, port, "check", "small")?
        .env("RUNTIME_PROFILE", name)
        .args(pinned)
        .output()?;
    if !output.status.success() {
        return Err("Docker 연결 또는 런타임 이미지 확인 필요".into());
    }
    Ok(String::from_utf8(output.stdout)?.trim().to_string())
}
pub fn spawn(root: &Path, port: u16, cmd: &Value, settings: &Value, image: &str) -> Result<Child> {
    // Protected launches must replace stale flows on an existing volume.
    let version = if settings["functionExternalModules"] == false {
        json!(format!(
            "protected-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        ))
    } else {
        cmd["version"].clone()
    };
    let data = json!({"volumeId":cmd["volumeId"],"network":cmd["network"],"flows":cmd["flows"],"version":version,"env":cmd["env"].as_object().cloned().unwrap_or_default(),"settings":settings});
    let mut child = manager(root, port, image, &size(cmd))?
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    if let Err(err) = writeln!(child.stdin.as_mut().unwrap(), "{data}") {
        let _ = child.kill();
        let _ = child.wait();
        return Err(err.into());
    }
    Ok(child)
}
