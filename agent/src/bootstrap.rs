use super::{control, env, fs, instances, json, Result};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
const LIMIT: u64 = 256 * 1024 * 1024;
fn location() -> Result<Option<(PathBuf, String)>> {
    if !Path::new("runtime.sha256").try_exists()? {
        return Ok(None);
    }
    let pin = fs::read_to_string("runtime.sha256")?;
    let sha = pin.trim();
    if !control::valid(sha, 64) {
        return Err("runtime pin".into());
    }
    let dest = env::current_dir()?
        .join(env::var("STATE")?)
        .join("engines")
        .join(sha);
    Ok(Some((dest, sha.into())))
}
fn node_path(dir: &Path) -> PathBuf {
    dir.join("bin")
        .join(format!("node{}", env::consts::EXE_SUFFIX))
}
pub fn node() -> Result<PathBuf> {
    Ok(match location()? {
        Some((base, _)) => node_path(&base),
        None => "node".into(),
    })
}
pub fn home() -> Result<Option<PathBuf>> {
    Ok(location()?.map(|(p, _)| p.join("agent/runtime/node_modules/node-red")))
}
pub fn prepare(token: &str, renewed: &Path) -> Result<()> {
    let Some((dest, sha)) = location()? else {
        return Ok(());
    };
    if dest.try_exists()? {
        return verify(&dest);
    }
    let parent = dest.parent().unwrap();
    fs::create_dir_all(parent)?;
    let file = format!("{sha}.fpruntime");
    let inbox = PathBuf::from(env::var_os("FLOW_RUNTIME_INBOX").unwrap_or_else(|| "inbox".into()))
        .join(file);
    let data = if inbox.try_exists()? {
        let mut bytes = vec![];
        fs::File::open(inbox)?
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)?;
        bytes
    } else {
        control::post(
            token,
            renewed,
            "/runtime-bootstrap",
            &json!({"sha256":sha}),
            LIMIT,
        )?
    };
    if data.len() as u64 > LIMIT || format!("{:x}", Sha256::digest(&data)) != sha {
        return Err("Node.js 런타임 해시 불일치".into());
    }
    let tmp = tempfile::Builder::new()
        .prefix(".runtime-")
        .tempdir_in(parent)?;
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(&data[..]));
    let mut remaining = 1024u64 * 1024 * 1024;
    for entry in tar.entries()? {
        let mut e = entry?;
        let t = e.header().entry_type();
        remaining = remaining.checked_sub(e.size()).ok_or("runtime size")?;
        if !(t.is_file() || t.is_dir()) || !e.unpack_in(tmp.path())? {
            return Err("runtime archive".into());
        }
    }
    verify(tmp.path())?;
    fs::rename(tmp.path(), dest)?;
    Ok(())
}
fn verify(d: &Path) -> Result<()> {
    if !node_path(d).is_file() || !d.join("bin/node_modules/npm/bin/npm-cli.js").is_file() {
        return Err("Node.js 런타임 누락".into());
    }
    instances::version(&d.join("agent/runtime/node_modules/node-red"))?;
    Ok(())
}
