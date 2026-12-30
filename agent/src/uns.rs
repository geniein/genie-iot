use super::{control, fs, json, state, Result, Value};
use std::path::Path;

// Keep the previous credentials intact until the new runtime is healthy.
fn cache(cmd: &Value) -> &'static str {
    if cmd["unsAlternate"] == true {
        ".industrial-mqtt-alt.json"
    } else {
        ".industrial-mqtt.json"
    }
}

pub fn provision(root: &Path, cmd: &Value, key: &str, renewed: &Path) -> Result<()> {
    if cmd["unsManaged"] != true {
        return Ok(());
    }
    if std::env::var_os("MQTT_HOST").is_none() {
        return Err("UNS requires device TLS".into());
    }
    let bytes = control::post(key, renewed, "/runtime-uns", &json!({}), 1048576)?;
    validate(&bytes)?;
    state::replace(root, cache(cmd), &bytes)
}

fn validate(bytes: &[u8]) -> Result<Value> {
    let p: Value = serde_json::from_slice(bytes)?;
    let url = reqwest::Url::parse(p["url"].as_str().ok_or("industrial MQTT URL")?)?;
    if !(url.scheme() == "mqtts" || (url.scheme() == "mqtt" && url.host_str() == Some("127.0.0.1")))
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || !p["paths"].is_array()
        || p["password"].as_str().unwrap_or("").is_empty()
        || p["source"].as_str().unwrap_or("").len() != 36
    {
        return Err("invalid industrial MQTT profile".into());
    }
    Ok(p)
}

pub fn configure(root: &Path, cmd: &Value, settings: &mut Value, docker: bool) -> Result<()> {
    let file = if cmd["unsManaged"] == true {
        Some(root.join(cache(cmd)))
    } else {
        std::env::var_os("FLOW_UNS_CONFIG_FILE").map(std::path::PathBuf::from)
    };
    let Some(file) = file else { return Ok(()) };
    let meta = fs::symlink_metadata(&file)?;
    if !meta.is_file() || meta.len() > 1048576 {
        return Err("invalid industrial profile".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o077 != 0 {
            return Err("UNS profile requires mode 0600".into());
        }
    }
    settings["flowUns"] = validate(&fs::read(file)?)?;
    if !docker {
        let dir = root.join(".industrial-nodes");
        if dir.is_symlink() {
            return Err("invalid node directory".into());
        }
        fs::create_dir_all(&dir)?;
        for (name, bytes) in [
            (
                "industrial.js",
                include_bytes!("../../node-red-flow-platform/industrial.js").as_slice(),
            ),
            (
                "industrial.html",
                include_bytes!("../../node-red-flow-platform/industrial.html").as_slice(),
            ),
            (
                "edge.js",
                include_bytes!("../../node-red-flow-platform/edge.js").as_slice(),
            ),
        ] {
            state::replace(&dir, name, bytes)?;
        }
        let mut paths = vec![json!(dir.canonicalize()?)];
        if let Some(existing) = settings.get("nodesDir") {
            paths.push(existing.clone());
        }
        settings["nodesDir"] = json!(paths);
    }
    Ok(())
}
