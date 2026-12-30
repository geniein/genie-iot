// Only the local instance is probed. Never follow redirects or run a shell.
use std::io::{BufRead, BufReader, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub fn status(port: u16, path: &str) -> super::Result<u16> {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let timeout = Duration::from_millis(800);
    let mut socket = TcpStream::connect_timeout(&addr, timeout)?;
    socket.set_read_timeout(Some(timeout))?;
    socket.set_write_timeout(Some(timeout))?;
    validate(path)?;
    write!(
        socket,
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    )?;
    let deadline = Instant::now() + timeout;
    let mut reader = BufReader::new(socket);
    let mut line = Vec::new();
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() || line.len() >= 512 {
            return Err("HTTP status timeout or too long".into());
        }
        reader.get_ref().set_read_timeout(Some(remaining))?;
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            return Err("Incomplete HTTP response".into());
        }
        let n = buf
            .iter()
            .position(|b| *b == b'\n')
            .map_or(buf.len(), |i| i + 1);
        if n + line.len() > 512 {
            return Err("HTTP status too long".into());
        }
        line.extend_from_slice(&buf[..n]);
        reader.consume(n);
        if line.ends_with(b"\n") {
            break;
        }
    }
    let line = std::str::from_utf8(&line)?;
    let mut parts = line.split_ascii_whitespace();
    if !matches!(parts.next(), Some("HTTP/1.1" | "HTTP/1.0")) {
        return Err("Invalid HTTP response".into());
    }
    Ok(parts.next().ok_or("Missing HTTP status")?.parse()?)
}

pub fn verify(port: u16, path: &str, done: &AtomicBool) -> super::Result<()> {
    if path.is_empty() {
        return Ok(());
    }
    validate(path)?;
    let mut reason = String::new();
    for attempt in 0..3 {
        if done.load(Ordering::SeqCst) {
            return Err("종료".into());
        }
        match status(port, path) {
            Ok(200..=299) => return Ok(()),
            Ok(code) => reason = format!("HTTP {code}"),
            Err(e) => reason = e.to_string(),
        }
        if attempt < 2 {
            std::thread::sleep(Duration::from_millis(350));
        }
    }
    Err(format!("상태 확인 실패 · {path} · {reason}").into())
}

#[test]
fn restrict_paths() {
    for path in ["//invalid", "/abc\r\n", "/../", "http://test"] {
        assert!(verify(1, path, &AtomicBool::new(false)).is_err())
    }
}

fn validate(path: &str) -> super::Result<()> {
    if path.len() > 160
        || !path.starts_with('/')
        || path.contains("//")
        || path.contains("..")
        || !path
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"/_-.".contains(&c))
    {
        return Err("잘못된 상태 확인 경로".into());
    }
    Ok(())
}

pub fn misses(prior: u32, code: i32, recover_5xx: bool) -> u32 {
    if code < 0 || (recover_5xx && (500..600).contains(&code)) {
        prior.saturating_add(1)
    } else {
        0
    }
}
#[test]
fn opt_in_server_errors() {
    assert_eq!(misses(2, 503, false), 0);
    assert_eq!(misses(2, 503, true), 3);
    assert_eq!(misses(2, 404, true), 0);
    assert_eq!(misses(2, -1, false), 3);
}
