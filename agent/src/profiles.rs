use super::{control, fs, json, releases, Result, Value};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256, Sha512};
use std::path::Path;
fn read(p: &Path) -> Result<Value> {
    Ok(serde_json::from_slice(&fs::read(p)?)?)
}
fn verify(dir: &Path, name: &str) -> Result<Vec<String>> {
    let pkg = read(&dir.join("package.json"))?;
    let lock = read(&dir.join("package-lock.json"))?;
    let review = read(&dir.join("review.json"))?;
    let digest = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&[&pkg, &lock, &review])?)
    );
    if name != format!("pkg-{}", &digest[..40])
        || lock["lockfileVersion"] != 3
        || pkg
            .as_object()
            .ok_or("package")?
            .keys()
            .any(|s| !matches!(s.as_str(), "name" | "private" | "dependencies"))
    {
        return Err("profile digest".into());
    }
    let deps = pkg["dependencies"]
        .as_object()
        .filter(|o| !o.is_empty())
        .ok_or("dependencies")?;
    for (n, v) in deps {
        if v.as_str()
            .is_none_or(|s| node_semver::Version::parse(s).is_err())
            || lock["packages"][format!("node_modules/{n}")]["version"] != *v
        {
            return Err("dependency".into());
        }
    }
    let mut files = vec![];
    let inventory = review["inventory"]
        .as_array()
        .filter(|a| !a.is_empty())
        .ok_or("inventory")?;
    for (k, m) in lock["packages"].as_object().ok_or("lock")? {
        if k.is_empty() {
            continue;
        }
        let n = k.rsplit("node_modules/").next().unwrap();
        if !releases::validate_path(k)
            || n == "node-red"
            || n.starts_with("@node-red/")
            || ["link", "inBundle", "hasInstallScript"]
                .iter()
                .any(|s| m[*s] == true)
            || m["optional"] != true
                && !inventory
                    .iter()
                    .any(|p| p["name"] == n && p["version"] == m["version"])
        {
            return Err("invalid module".into());
        }
        let hash = STANDARD.decode(
            m["integrity"]
                .as_str()
                .and_then(|s| s.strip_prefix("sha512-"))
                .ok_or("integrity")?,
        )?;
        if hash.len() != 64 {
            return Err("digest".into());
        }
        let file = format!(
            "{}.tgz",
            hash[..32]
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        );
        if m["resolved"] != format!("file:{file}")
            || Sha512::digest(fs::read(dir.join(&file))?)[..] != hash
        {
            return Err("profile integrity".into());
        }
        files.push(file);
    }
    Ok(files)
}
pub fn download(root: &Path, name: &str, key: &str, renewed: &Path) -> Result<()> {
    if !name
        .strip_prefix("pkg-")
        .is_some_and(|v| control::valid(v, 40))
    {
        return Err("profile".into());
    }
    let p = root.join("approved");
    fs::create_dir_all(&p)?;
    let temp = tempfile::tempdir_in(&p)?;
    let reply: Value = serde_json::from_slice(&control::post(
        key,
        renewed,
        "/runtime-package",
        &json!({"job":name,"phase":"package"}),
        36 * 1024 * 1024,
    )?)?;
    if reply["name"] != name {
        return Err("profile name".into());
    }
    for (n, b) in reply["data"].as_object().ok_or("data")? {
        if !matches!(
            n.as_str(),
            "package.json" | "package-lock.json" | "review.json"
        ) && !n
            .strip_suffix(".tgz")
            .is_some_and(|v| control::valid(v, 64))
        {
            return Err("file".into());
        }
        control::write(
            &temp.path().join(n),
            &STANDARD.decode(b.as_str().ok_or("data")?)?,
        )?;
    }
    verify(temp.path(), name)?;
    fs::rename(temp.path(), p.join(name))?;
    Ok(())
}
pub fn prepare(cmd: &Value, root: &Path, name: &str) -> Result<String> {
    if name.len() > 48
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
    {
        return Err("invalid profile".into());
    }
    let offline = name.starts_with("pkg-");
    let mut base = Path::new("agent/profiles").join(name);
    if offline && !base.exists() {
        base = root.join("approved").join(name)
    }
    let lock = fs::read(base.join("package-lock.json"))?;
    let pkg = fs::read(base.join("package.json"))?;
    let data: Value = serde_json::from_slice(&lock)?;
    let files = if offline {
        verify(&base, name)?
    } else {
        vec![]
    };
    let parent = root.join("packages");
    fs::create_dir_all(&parent)?;
    let dest = parent.join(if offline {
        name.to_owned()
    } else {
        format!(
            "{:x}",
            Sha256::new()
                .chain_update(&lock)
                .chain_update(&pkg)
                .finalize()
        )
    });
    let tmp = tempfile::tempdir_in(&parent)?;
    let ready = dest.join(".ready").is_file();
    let dir = if ready { dest.as_path() } else { tmp.path() };
    if !ready {
        fs::write(dir.join("package.json"), pkg)?;
        fs::write(dir.join("package-lock.json"), lock)?;
        for f in files {
            fs::copy(base.join(&f), dir.join(&f))?;
        }
        releases::npm(dir, offline, false)?;
    }
    let version =
        super::instances::version(releases::entry(cmd, root)?.parent().ok_or("runtime")?)?;
    let ver = node_semver::Version::parse(version)?;
    let mut list = vec![];
    let re = regex::Regex::new(r#"\.registerType\(\s*["']([^"']+)["']"#)?;
    for (k, m) in data["packages"].as_object().ok_or("lock")? {
        if k.is_empty() {
            continue;
        }
        if !releases::validate_path(k) {
            return Err("package path".into());
        }
        let d = dir.join(k);
        if m["optional"] == true && !d.exists() {
            continue;
        }
        let p = read(&d.join("package.json"))?;
        if p["name"] != k.rsplit("node_modules/").next().unwrap() || p["version"] != m["version"] {
            return Err("package version".into());
        }
        let requires = p["node-red"]["version"]
            .as_str()
            .or(p["engines"]["node-red"].as_str())
            .unwrap_or("*");
        if !node_semver::Range::parse(requires)?.satisfies(&ver) {
            return Err("Node-RED 호환성 확인 필요".into());
        }
        let mut nodes = vec![];
        let mut types = vec![];
        for (n, f) in p["node-red"]["nodes"].as_object().into_iter().flatten() {
            nodes.push(n);
            let file = d.join(f.as_str().ok_or("file")?).canonicalize()?;
            if !file.starts_with(d.canonicalize()?) || !file.is_file() {
                return Err("node path".into());
            }
            if file.metadata()?.len() <= 2097152 {
                for c in re.captures_iter(&fs::read_to_string(file)?) {
                    if !types.iter().any(|s| s == &c[1]) {
                        types.push(c[1].to_owned());
                    }
                }
            }
        }
        list.push(json!({"name":p["name"],"version":p["version"],"license":p["license"].as_str().unwrap_or("UNKNOWN"),"requires":requires,"nodes":nodes,"types":types}));
    }
    super::state::replace(dir, "inventory.json", &serde_json::to_vec(&list)?)?;
    if !ready {
        fs::write(dir.join(".ready"), "ok")?;
        fs::rename(dir, &dest)?;
    }
    Ok(dest.to_str().ok_or("path")?.into())
}
