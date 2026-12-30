// Only the local operator can configure destinations. No reads or writes of process data.
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
fn check(kind: &str, addr: SocketAddr) -> super::Result<&'static str> {
    let timeout = Duration::from_millis(1200);
    let mut stream = TcpStream::connect_timeout(&addr, timeout)?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;
    match kind {
        "PLC" | "Modbus TCP" => Ok("tcp"),
        "MQTT" => {
            stream.write_all(&[0x10, 12, 0, 4, b'M', b'Q', b'T', b'T', 4, 2, 0, 15, 0, 0])?;
            let mut ack = [0; 4];
            stream.read_exact(&mut ack)?;
            if ack[..3] != [0x20, 2, 0] {
                return Err("Invalid CONNACK".into());
            }
            if ack[3] != 0 {
                return Ok("refused");
            }
            stream.write_all(&[0xe0, 0])?;
            Ok("connack")
        }
        "OPC UA" => {
            let url = format!("opc.tcp://{addr}");
            let mut hello = b"HELF".to_vec();
            for v in [
                32 + url.len() as u32,
                0,
                65536,
                65536,
                0,
                0,
                url.len() as u32,
            ] {
                hello.extend(v.to_le_bytes());
            }
            hello.extend(url.as_bytes());
            stream.write_all(&hello)?;
            let mut ack = [0; 8];
            stream.read_exact(&mut ack)?;
            if &ack[..4] == b"ERRF" {
                return Ok("refused");
            }
            if &ack[..4] != b"ACKF" || u32::from_le_bytes(ack[4..].try_into()?) != 28 {
                return Err("Invalid ACK".into());
            }
            stream.read_exact(&mut [0; 20])?;
            Ok("ack")
        }
        _ => Err("Unknown protocol".into()),
    }
}
fn read(path: &str) -> super::Result<Value> {
    let rows: Vec<Value> = serde_json::from_slice(&fs::read(path)?)?;
    if rows.len() > 8 {
        return Err("Limit".into());
    }
    let mut result = vec![];
    for row in rows {
        let kind = row["kind"].as_str().ok_or("kind")?;
        let name = row["name"].as_str().ok_or("name")?;
        let addr: SocketAddr = row["address"].as_str().ok_or("address")?.parse()?;
        if !matches!(kind, "PLC" | "Modbus TCP" | "MQTT" | "OPC UA")
            || name.is_empty()
            || name.len() > 96
            || addr.port() == 0
            || addr.ip().is_multicast()
            || addr.ip().is_unspecified()
        {
            return Err("Invalid equipment".into());
        }
        let start = Instant::now();
        let status = check(kind, addr).unwrap_or("unavailable");
        result.push(
            json!({"name":name,"kind":kind,"state":status,"ms":start.elapsed().as_millis() as u64}),
        );
    }
    Ok(json!(result))
}
pub fn start() -> Arc<Mutex<Value>> {
    let state = Arc::new(Mutex::new(Value::Null));
    if let Ok(path) = env::var("FIELD_CONFIG") {
        let out = state.clone();
        thread::spawn(move || loop {
            let next = read(&path).unwrap_or_else(
                |_| json!([{"kind":"config","name":"FIELD_CONFIG","state":"invalid","ms":0}]),
            );
            *out.lock().unwrap() = next;
            thread::sleep(Duration::from_secs(30));
        });
    }
    state
}
