use super::Result;
use serde_json::{json, Value};
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::Path,
};

pub fn lock(root: &Path) -> Result<File> {
    fs::create_dir_all(root)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(root, fs::Permissions::from_mode(0o700))?;
    }
    let f = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(root.join("agent.lock"))?;
    f.try_lock()
        .map_err(|_| "이 장치의 Agent가 이미 실행 중이거나 상태 잠금을 획득하지 못했습니다.")?;
    Ok(f)
}

pub fn replace(root: &Path, name: &str, bytes: &[u8]) -> Result<()> {
    let tmp = root.join(format!(".{name}.tmp"));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    if tmp.is_symlink() || tmp.try_exists()? {
        fs::remove_file(&tmp)?;
    }
    let mut file = opts.open(&tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(tmp, root.join(name))?;
    #[cfg(unix)]
    File::open(root)?.sync_all()?;
    Ok(())
}

pub fn checkpoint(
    root: &Path,
    active: bool,
    generation: u64,
    stable: &Value,
    failure: &str,
) -> Result<()> {
    let mut stable = stable.clone();
    if let Some(o) = stable.as_object_mut() {
        o.remove("editorHash");
        o.remove("seq");
    }
    let state = json!({"format":1,"isolated":failure == super::ISOLATED,"active":active,"generation":generation,"stable":stable,"failure":failure});
    replace(root, "runtime-state.json", &serde_json::to_vec(&state)?)
}

pub fn load(root: &Path) -> Result<Value> {
    let file = root.join("runtime-state.json");
    if !file.try_exists()? {
        return Ok(Value::Null);
    }
    let state: Value = serde_json::from_slice(&fs::read(file)?)?;
    let cmd = &state["stable"];
    if state["format"] != 1
        || !state["active"].is_boolean()
        || !state["generation"].is_u64()
        || (!cmd.is_null()
            && (!cmd["flows"].is_array()
                || !cmd["version"].is_u64()
                || !cmd["editorHash"].is_null()))
    {
        return Err("저장된 상태 형식 오류".into());
    }
    Ok(state)
}

pub fn event(root: &Path, events: &mut Vec<Value>, kind: &str, version: u64) {
    let time = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    events.push(json!({"time":time,"kind":kind,"version":version}));
    if events.len() > 32 {
        events.drain(..events.len() - 32);
    }
    if let Err(err) = replace(
        root,
        "events.json",
        &serde_json::to_vec(events).unwrap_or_default(),
    ) {
        eprintln!("이벤트 저장 실패: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stopping_overrides_last_good_and_invalid_state_is_rejected() {
        let dir = std::env::temp_dir().join(format!("fp-state-{}", std::process::id()));
        let _lock = lock(&dir).unwrap();
        assert!(lock(&dir).is_err());
        let cmd = json!({"editorHash":"temporary","flows":[],"version":2});
        checkpoint(&dir, true, 2, &cmd, "").unwrap();
        assert!(load(&dir).unwrap()["stable"]["editorHash"].is_null());
        checkpoint(&dir, false, 3, &cmd, "").unwrap();
        assert_eq!(load(&dir).unwrap()["active"], false);
        replace(&dir, "runtime-state.json", b"{").unwrap();
        assert!(load(&dir).is_err());
        drop(_lock);
        fs::remove_dir_all(dir).unwrap();
    }
}
