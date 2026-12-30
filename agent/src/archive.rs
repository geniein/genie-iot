use super::{control, fs, json, Result, Value};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, io::Read, path::Path};
const ITEMS: [&str; 6] = [
    "flows_cred.json",
    ".config.runtime.json",
    "context",
    "lib",
    "user-files",
    "files",
];
const LIMIT: u64 = 24 * 1024 * 1024;
type Entries = Vec<(String, String)>;
fn validate(name: &str, data: &[u8]) -> Result<()> {
    let special = ITEMS[..2].contains(&name);
    if name.len() > 512
        || (!special
            && !name
                .split_once('/')
                .is_some_and(|(d, _)| ITEMS[2..].contains(&d)))
        || name.split('/').any(|s| {
            s.is_empty()
                || s.ends_with(['.', ' '])
                || s.contains(['\\', ':'])
                || s.chars().any(char::is_control)
        })
    {
        return Err("파일 경로 오류".into());
    }
    if special {
        serde_json::from_slice::<Value>(data)?;
    }
    Ok(())
}
fn visit(root: &Path, name: &str, out: &mut Entries, left: &mut u64) -> Result<()> {
    let path = root.join(name);
    let st = match fs::symlink_metadata(&path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    if name.len() > 512 || st.is_symlink() {
        return Err("지원하지 않는 경로".into());
    }
    if st.is_dir() && !ITEMS[..2].contains(&name) {
        for item in fs::read_dir(path)? {
            visit(
                root,
                &format!("{name}/{}", item?.file_name().to_str().ok_or("name")?),
                out,
                left,
            )?
        }
        return Ok(());
    }
    if !st.is_file() || out.len() >= 4096 || st.len() > *left {
        return Err("파일 한도".into());
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(nix::libc::O_NOFOLLOW);
    }
    let f = options.open(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let m = f.metadata()?;
        if m.nlink() != 1 || m.ino() != st.ino() || m.dev() != st.dev() {
            return Err("변경된 경로".into());
        }
    }
    let mut data = vec![];
    (&f).take(*left + 1).read_to_end(&mut data)?;
    if data.len() as u64 != st.len() || f.metadata()?.modified()? != st.modified()? {
        return Err("변경된 파일".into());
    }
    validate(name, &data)?;
    *left -= st.len();
    out.push((name.into(), STANDARD.encode(data)));
    Ok(())
}
fn collect(root: &Path) -> Result<Entries> {
    let mut out = vec![];
    let mut left = LIMIT;
    for k in ITEMS {
        visit(root, k, &mut out, &mut left)?
    }
    Ok(out)
}
fn install(root: &Path, id: &str, entries: Entries) -> Result<()> {
    if !control::valid(id, 48) || entries.len() > 4096 {
        return Err("작업 ID 또는 파일 개수 오류".into());
    }
    let old = root.join(format!(".before-{id}"));
    if old.join(".complete").is_file() {
        return Ok(());
    }
    let stage = tempfile::tempdir_in(root)?;
    let mut left = LIMIT;
    let mut names = HashSet::new();
    for (k, b) in entries {
        let data = STANDARD.decode(b)?;
        left = left
            .checked_sub(data.len() as u64)
            .ok_or("파일 크기 초과")?;
        validate(&k, &data)?;
        if !names.insert(k.clone()) {
            return Err("중복 경로".into());
        }
        let p = stage.path().join(k);
        fs::create_dir_all(p.parent().unwrap())?;
        control::write(&p, &data)?;
    }
    fs::create_dir(&old)?;
    let mut moved = vec![];
    let mut added = vec![];
    let result = (|| -> Result<()> {
        for k in ITEMS {
            let p = root.join(k);
            if p.try_exists()? || p.is_symlink() {
                fs::rename(&p, old.join(k))?;
                moved.push(k);
            }
            let source = stage.path().join(k);
            if source.try_exists()? {
                fs::rename(source, p)?;
                added.push(k);
            }
        }
        control::write(&old.join(".complete"), b"ok")
    })();
    if result.is_err() {
        for k in added {
            fs::rename(root.join(k), stage.path().join(k))?
        }
        for k in moved {
            fs::rename(old.join(k), root.join(k))?
        }
        fs::remove_dir(old)?;
    }
    result
}
pub fn checkpoint(root: &Path, mode: &str, id: &str) -> Result<()> {
    if !control::valid(id, 48) {
        return Err("ID".into());
    }
    let dir = root.join("runtime-backups");
    fs::create_dir_all(&dir)?;
    let file = dir.join(id);
    if mode == "backup" {
        if !file.try_exists()? {
            let flows: Value = serde_json::from_slice(&fs::read(root.join("flows.json"))?)?;
            super::state::replace(
                &dir,
                id,
                &serde_json::to_vec(&json!({"entries":collect(root)?,"flows":flows}))?,
            )?;
        }
        Ok(())
    } else {
        let mut v: Value = serde_json::from_slice(&fs::read(file)?)?;
        install(
            root,
            &format!("{:x}", Sha256::digest(format!("restore-{id}")))[..48],
            serde_json::from_value(v["entries"].take())?,
        )
    }
}
pub fn transfer(root: &Path, mode: &str, id: &str, key: &str, renewed: &Path) -> Result<()> {
    if !control::valid(id, 48) {
        return Err("ID".into());
    }
    let post = |phase: &str, entries: Value| {
        control::post(
            key,
            renewed,
            "/runtime-data",
            &json!({"job":id,"phase":phase,"entries":entries}),
            36 * 1024 * 1024,
        )
    };
    let result = (|| -> Result<()> {
        if mode == "capture" {
            post("upload", json!(collect(root)?))?;
        } else {
            let mut v: Value = serde_json::from_slice(&post("download", Value::Null)?)?;
            install(root, id, serde_json::from_value(v["entries"].take())?)?;
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = post("failed", Value::Null);
    } else if mode == "restore" {
        post("installed", Value::Null)?;
    }
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restore() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        let id = "a".repeat(48);
        assert!(install(p, &id, vec![("files/../device.key".into(), "".into())]).is_err());
        install(p, &id, vec![("files/sample".into(), STANDARD.encode("ok"))]).unwrap();
        assert_eq!(collect(p).unwrap().len(), 1);
        install(p, &id, vec![]).unwrap();
        assert_eq!(fs::read(p.join("files/sample")).unwrap(), b"ok");
    }
}
