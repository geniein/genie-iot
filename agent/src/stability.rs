use std::time::{Duration, Instant};

#[derive(Default)]
pub struct Stability {
    since: Option<(u32, Instant)>,
    cpu_since: Option<Instant>,
    ram_since: Option<Instant>,
}
fn sustained(start: &mut Option<Instant>, high: bool, now: Instant) -> bool {
    if !high {
        *start = None;
        return false;
    }
    now.duration_since(*start.get_or_insert(now)) >= Duration::from_secs(30)
}
impl Stability {
    pub fn healthy_seconds(&mut self, pid: Option<u32>, now: Instant) -> u64 {
        let Some(pid) = pid else {
            self.since = None;
            return 0;
        };
        let (current, start) = self.since.get_or_insert((pid, now));
        if *current != pid {
            *current = pid;
            *start = now;
        }
        now.duration_since(*start).as_secs()
    }
    pub fn pressure(&mut self, cpu: f32, used: u64, total: u64, now: Instant) -> (bool, bool) {
        (
            sustained(&mut self.cpu_since, cpu >= 90., now),
            sustained(
                &mut self.ram_since,
                total > 0 && used as f64 / total as f64 >= 0.90,
                now,
            ),
        )
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn interrupts_reset_windows() {
        let mut s = Stability::default();
        let at = Instant::now();
        let t = |n| at + Duration::from_secs(n);
        assert_eq!(s.healthy_seconds(Some(1), at), 0);
        assert_eq!(s.healthy_seconds(Some(1), t(300)), 300);
        assert_eq!(s.healthy_seconds(Some(2), t(301)), 0);
        s.healthy_seconds(None, t(302));
        assert_eq!(s.healthy_seconds(Some(2), t(600)), 0);
        assert_eq!(s.pressure(99., 95, 100, at), (false, false));
        assert_eq!(s.pressure(90., 90, 100, t(30)), (true, true));
        assert_eq!(s.pressure(89., 0, 0, t(31)), (false, false));
        assert_eq!(s.pressure(99., 95, 100, t(32)), (false, false));
    }
}
