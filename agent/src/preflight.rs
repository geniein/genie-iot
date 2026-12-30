use super::Result;
use std::net::TcpListener;

pub fn check(port: u16, running: bool, available: u64, free: u64, reserve: u64) -> Result<()> {
    if available > 0 && available < 128 * 1048576 {
        return Err("배포 전 가용 메모리 128 MiB 미만".into());
    }
    if free < reserve.max(64).saturating_mul(1048576) {
        return Err("배포 전 최소 디스크 여유 공간 부족".into());
    }
    if !running {
        TcpListener::bind(("127.0.0.1", port))
            .map_err(|e| format!("런타임 포트 {port} 사용 불가 · {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn admission() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let mib = 1048576;
        assert!(check(port, false, 128 * mib, 64 * mib, 0).is_err());
        assert!(check(port, true, 128 * mib, 64 * mib, 0).is_ok());
        assert!(check(port, true, 127 * mib, 64 * mib, 0).is_err());
        assert!(check(port, true, 128 * mib, 63 * mib, 0).is_err());
        assert!(check(port, true, 128 * mib, 64 * mib, 65).is_err());
    }
}
