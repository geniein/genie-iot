use super::{Result, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path};

const FILE: &str = "managed-config.json";
pub fn digest(root: &Path) -> Result<String> {
    let path = root.join(FILE);
    if !path.try_exists()? {
        return Ok(String::new());
    }
    let meta = fs::symlink_metadata(&path)?;
    if !meta.is_file() || meta.len() > 16384 {
        return Err("invalid config".into());
    }
    Ok(format!("{:x}", Sha256::digest(fs::read(path)?)))
}
pub fn apply(root: &Path, cmd: &Value) -> Result<()> {
    let body = cmd.as_str().ok_or("invalid body")?;
    if body.len() > 16384 {
        return Err("config too large".into());
    }
    let obj: Value = serde_json::from_str(body)?;
    let entries = obj.as_object().ok_or("invalid config")?;
    if entries.len() > 8 {
        return Err("too many files".into());
    }
    for (key, value) in entries {
        if key.len() > 48
            || !key.ends_with(".json")
            || !key.as_bytes()[0].is_ascii_alphanumeric()
            || !key[..key.len() - 5]
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
            || !value.is_object()
        {
            return Err("invalid config file".into());
        }
    }
    let tmp = root.join(format!(
        ".config-{}-{}.tmp",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos()
    ));
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)?;
    let result = (|| -> Result<()> {
        f.write_all(body.as_bytes())?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, root.join(FILE))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}
#[test]
fn config_scope() {
    let dir = std::env::temp_dir().join(format!("flow-config-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    assert!(apply(&dir, &Value::from(r#"{"../a.json":{}}"#)).is_err());
    apply(&dir, &Value::from(r#"{"a.json":{"x":2}}"#)).unwrap();
    assert_eq!(digest(&dir).unwrap().len(), 64);
    fs::remove_dir_all(dir).unwrap();
}
