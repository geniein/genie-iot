use super::{json, Result, Value};
use serde::Deserialize;
use std::{collections::HashSet, net::Ipv4Addr};

#[derive(Deserialize, Debug, PartialEq, Eq, Hash)]
#[serde(deny_unknown_fields)]
struct Endpoint {
    ip: Ipv4Addr,
    port: u16,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Policy {
    #[serde(rename = "allowedNodes")]
    nodes: HashSet<String>,
    #[serde(default)]
    tcp: Vec<Endpoint>,
}

fn endpoints(items: &[Endpoint]) -> Result<()> {
    if items.len() > 32
        || items.iter().collect::<HashSet<_>>().len() != items.len()
        || items.iter().any(|r| {
            r.port == 0
                || r.ip.is_loopback()
                || r.ip.is_link_local()
                || matches!(r.ip.octets()[0], 0 | 224..=255)
        })
    {
        return Err("잘못된 TCP 대상 또는 중복 규칙".into());
    }
    Ok(())
}
fn check(cmd: &Value, docker: bool, policy: Option<Policy>, deny_bridge: bool) -> Result<bool> {
    let n = &cmd["network"];
    let rules = match n["mode"].as_str() {
        None if n.is_null() => vec![],
        Some("isolated") => vec![],
        Some("bridge") if docker && !deny_bridge && policy.is_none() => vec![],
        Some("restricted") if docker => {
            let list: Vec<Endpoint> = serde_json::from_value(n["rules"].clone())?;
            if list.is_empty() {
                return Err("TCP 허용 대상 필요".into());
            }
            endpoints(&list)?;
            list
        }
        _ => return Err("현장 네트워크 정책 위반".into()),
    };
    let Some(p) = policy else { return Ok(false) };
    if !docker || !cmd["editorHash"].is_null() {
        return Err("보호 모드는 Docker 전용이며 편집을 허용하지 않습니다".into());
    }
    endpoints(&p.tcp)?;
    if rules.iter().any(|r| !p.tcp.contains(r)) {
        return Err("현장 허용 목록 외 TCP 대상".into());
    }
    for node in cmd["flows"].as_array().ok_or("flows")? {
        let kind = node["type"].as_str().ok_or("node type")?;
        if matches!(kind, "exec" | "file" | "file in" | "watch") || !p.nodes.contains(kind) {
            return Err("현장 정책에서 허용하지 않은 노드".into());
        }
    }
    Ok(true)
}
pub fn enforce(cmd: &Value, docker: bool) -> Result<bool> {
    let policy = std::env::var_os("FLOW_RUNTIME_POLICY_FILE")
        .map(|path| -> Result<Policy> { Ok(serde_json::from_slice(&std::fs::read(path)?)?) })
        .transpose()?;
    check(
        cmd,
        docker,
        policy,
        std::env::var("FLOW_DENY_BRIDGE").as_deref() == Ok("1"),
    )
}
pub fn harden(settings: &mut Value) {
    settings["externalModules"] = json!({"autoInstall":false,"palette":{"allowInstall":false,"allowUpload":false},"modules":{"allowInstall":false}});
    settings["functionExternalModules"] = json!(false);
    settings["nodesExcludes"] = json!(["90-exec.js", "10-file.js", "23-watch.js"]);
}
#[cfg(test)]
mod tests {
    use super::*;
    fn local() -> Option<Policy> {
        Some(serde_json::from_value(json!({"allowedNodes":["tab","inject","exec"],"tcp":[{"ip":"192.168.1.5","port":502}]})).unwrap())
    }
    #[test]
    fn strict_launch() {
        let mut c = json!({"flows":[{"type":"inject"}]});
        assert!(check(&c, true, local(), false).unwrap());
        assert!(check(&c, false, local(), false).is_err());
        c["editorHash"] = json!("x");
        assert!(check(&c, true, local(), false).is_err());
        c["editorHash"] = Value::Null;
        for k in ["exec", "unknown", "file"] {
            c["flows"][0]["type"] = json!(k);
            assert!(check(&c, true, local(), false).is_err());
        }
    }
    #[test]
    fn local_ceiling() {
        let mut c = json!({"flows":[],"network":{"mode":"bridge"}});
        assert!(check(&c, true, local(), false).is_err());
        assert!(check(&c, true, None, true).is_err());
        c["network"] = json!({"mode":"restricted","rules":[{"ip":"192.168.1.5","port":502}]});
        assert!(check(&c, true, local(), false).is_ok());
        c["network"]["rules"][0]["port"] = json!(503);
        assert!(check(&c, true, local(), false).is_err());
        for ip in ["127.0.0.1", "169.254.1.1", "0.1.1.1", "224.0.0.1"] {
            c["network"]["rules"][0]["ip"] = json!(ip);
            assert!(check(&c, true, None, false).is_err());
        }
    }
}
