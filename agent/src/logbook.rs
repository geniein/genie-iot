use super::{state, Result};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
const CAP: usize = 10000;
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(untagged)]
enum Saved {
    Current { rows: VecDeque<Value>, lost: u64 },
    Legacy(VecDeque<Value>),
}
const FILE: &str = "pending-logs.json";
#[derive(Default)]
pub struct Book {
    rows: VecDeque<Value>,
    dirty: bool,
    seq: u64,
    lost: u64,
}
impl Book {
    pub fn load(root: &Path) -> Self {
        let mut b = Self::default();
        match fs::read(root.join(FILE)) {
            Ok(data) => match serde_json::from_slice::<Saved>(&data) {
                Ok(Saved::Legacy(rows)) => b.rows = rows,
                Ok(Saved::Current { rows, lost }) => {
                    b.rows = rows;
                    b.lost = lost
                }
                Err(e) => eprintln!("로그 대기열 읽기 실패: {e}"),
            },
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                eprintln!("로그 대기열 접근 실패: {e}")
            }
            _ => {}
        }
        b
    }
    pub fn push(&mut self, line: &str) {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        self.seq += 1;
        if self.rows.len() >= CAP {
            self.rows.pop_front();
            self.lost = self.lost.saturating_add(1);
        }
        self.rows.push_back(json!({"id":format!("{:x}-{:x}-{:x}",now.as_nanos(),std::process::id(),self.seq),"time":now.as_millis() as u64,"message":line.chars().take(2000).collect::<String>()}));
        self.dirty = true;
    }
    pub fn flush(&mut self, root: &Path) -> Result<()> {
        if self.dirty {
            #[derive(serde::Serialize)]
            struct Pending<'a> {
                rows: &'a VecDeque<Value>,
                lost: u64,
            }
            state::replace(
                root,
                FILE,
                &serde_json::to_vec(&Pending {
                    rows: &self.rows,
                    lost: self.lost,
                })?,
            )?;
            self.dirty = false;
        }
        Ok(())
    }
    pub fn report(&mut self, root: &Path, r: &mut Value) {
        r["logWriteError"] = json!(self.flush(root).is_err());
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        r["oldestLogSeconds"] = json!(self
            .rows
            .front()
            .and_then(|v| v["time"].as_u64())
            .map(|t| now.saturating_sub(t) / 1000)
            .unwrap_or(0));
        r["logPending"] = json!(self.rows.len());
        r["logDropped"] = json!(self.lost);
        r["logBatch"] = json!(self.rows.iter().take(64).collect::<Vec<_>>());
    }
    pub fn ack(&mut self, id: &str) {
        if let Some(i) = self.rows.iter().take(64).position(|x| x["id"] == id) {
            self.rows.drain(..=i);
            self.dirty = true;
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replay() {
        let dir = std::env::temp_dir().join(format!("flow-log-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let mut b = Book::default();
        for _ in 0..66 {
            b.push("repeat");
        }
        let mut r = json!({});
        b.report(&dir, &mut r);
        assert_eq!(r["logBatch"].as_array().unwrap().len(), 64);
        let mut b = Book::load(&dir);
        b.ack("unknown");
        assert_eq!(b.rows.len(), 66);
        b.ack(r["logBatch"][63]["id"].as_str().unwrap());
        b.flush(&dir).unwrap();
        assert_eq!(Book::load(&dir).rows.len(), 2);
        fs::write(dir.join(FILE), b"[]").unwrap();
        let mut b = Book::load(&dir);
        for _ in 0..CAP + 2 {
            b.push("offline");
        }
        b.flush(&dir).unwrap();
        let saved = Book::load(&dir);
        assert_eq!((saved.lost, saved.rows.len()), (2, CAP));
        fs::remove_dir_all(dir).unwrap();
    }
}
