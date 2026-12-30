import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { verifyRelease, verifyChunk } from "./software-package.mjs";
export function environment(rule) {
  const pairs = Object.entries(rule.environment || {});
  if (
    pairs.length > 64 ||
    pairs.some(
      ([k, v]) =>
        !/^APP_[A-Z0-9_]{1,60}$/.test(k) ||
        typeof v !== "string" ||
        v.length > 4096 ||
        v.includes("\0"),
    )
  )
    throw Error("앱 환경변수 정책 오류");
  return Object.fromEntries(pairs);
}
export function validateTarget(p, bundle, rule, pem) {
  const approval = verifyRelease(bundle, pem);
  const m = bundle.manifest;
  if (
    approval !== p.approval ||
    m.sha256 !== p.sha256 ||
    m.app !== p.app ||
    m.version !== p.version ||
    m.arch !== process.arch ||
    m.runtime !== rule.runtime
  )
    throw Error("배포 정책 불일치");
  if (
    m.runtime === "host" &&
    (m.platform !== process.platform ||
      !Array.isArray(rule.approvals) ||
      !rule.approvals.includes(approval))
  )
    throw Error("현장 실행 승인 필요");
  return approval;
}
export async function materialize(p, bundle, rule, pem, base, dir, download) {
  const approval = validateTarget(p, bundle, rule, pem),
    m = bundle.manifest;
  const cache = path.join(base, approval);
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  checkSpace(dir, m.size);
  const hash = createHash("sha256");
  let index = 0,
    buf = Buffer.alloc(0),
    pos = 0;
  for (const { name, size } of m.files) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
    if (m.runtime !== "host")
      for (let folder = path.dirname(file); ; folder = path.dirname(folder)) {
        fs.chmodSync(folder, 0o755);
        if (folder === dir) break;
      }
    const fd = fs.openSync(file, "wx", 0o600);
    try {
      let left = size;
      while (left > 0) {
        if (pos === buf.length) {
          const part = path.join(cache, String(index));
          try {
            const stat = fs.lstatSync(part);
            if (!stat.isFile() || stat.size > 4194304) throw Error();
            buf = fs.readFileSync(part);
            verifyChunk(m, index, buf);
          } catch {
            let r;
            try {
              r = await download(p.target, index);
            } catch {
              throw Object.assign(Error("전송 중단 · 재시도 대기"), {
                retryable: true,
              });
            }
            buf = Buffer.from(r.data, "base64");
            verifyChunk(m, index, buf);
            const tmp = part + ".tmp";
            fs.rmSync(tmp, { force: true });
            fs.writeFileSync(tmp, buf, { flag: "wx", mode: 0o600 });
            fs.renameSync(tmp, part);
          }
          hash.update(buf);
          index++;
          pos = 0;
        }
        const len = fs.writeSync(
          fd,
          buf,
          pos,
          Math.min(left, buf.length - pos),
        );
        if (!len) throw Error("패키지 저장 실패");
        pos += len;
        left -= len;
      }
      fs.fchmodSync(fd, name === m.entry ? 0o555 : 0o444);
    } finally {
      fs.closeSync(fd);
    }
  }
  if (hash.digest("hex") !== m.sha256) throw Error("전체 파일 무결성 오류");
  if (!rule.offlineStart) fs.rmSync(cache, { recursive: true, force: true });
  return path.join(dir, m.entry);
}

import { setTimeout as sleep } from "node:timers/promises";
import { CHUNK } from "./software-package.mjs";
function checkSpace(dir, bytes) {
  const s = fs.statfsSync(dir);
  if (s.bavail * s.bsize < bytes + 128 * 1024 ** 2)
    throw Object.assign(Error("디스크 여유 공간 부족"), { space: true });
}
export function sweep(base, keep, pattern, now = Date.now()) {
  if (!fs.existsSync(base)) return;
  for (const item of fs.readdirSync(base, { withFileTypes: true })) {
    if (!item.isDirectory() || !pattern.test(item.name) || keep.has(item.name))
      continue;
    const dir = path.join(base, item.name);
    if (now - fs.lstatSync(dir).mtimeMs > 7 * 86400000)
      fs.rmSync(dir, { recursive: true, force: true });
  }
}
export function transfers(base, policy, download) {
  const jobs = new Map(),
    bundles = new Map();
  let busy = false;
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  async function prepare(p, j) {
    const rule = policy.apps[p.app],
      bundle = await download(p.target, undefined, j.signal);
    const approval = validateTarget(p, bundle, rule, policy.publicKey);
    const m = bundle.manifest,
      cache = path.join(base, approval);
    j.signal.throwIfAborted();
    fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
    const started = Date.now(),
      limit = Number(policy.downloadKiBps);
    let network = 0;
    j.total = m.size;
    j.bytes = 0;
    j.rate = 0;
    for (let i = 0; i < m.chunks.length; i++) {
      j.signal.throwIfAborted();
      const file = path.join(cache, String(i));
      const since = Date.now();
      let bytes;
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size > CHUNK) throw Error();
        bytes = fs.readFileSync(file);
        verifyChunk(m, i, bytes);
      } catch {
        checkSpace(cache, m.size - j.bytes + CHUNK);
        bytes = Buffer.from(
          (await download(p.target, i, j.signal)).data,
          "base64",
        );
        j.signal.throwIfAborted();
        verifyChunk(m, i, bytes);
        const tmp = file + ".part";
        fs.rmSync(tmp, { force: true });
        fs.writeFileSync(tmp, bytes, { flag: "wx", mode: 0o600 });
        fs.renameSync(tmp, file);
        network += bytes.length;
        if (Number.isFinite(limit) && limit >= 1)
          await sleep(
            Math.max(
              0,
              (1000 * bytes.length) / (limit * 1024) - (Date.now() - since),
            ),
            null,
            { signal: j.signal },
          );
      }
      j.error = "";
      j.bytes += bytes.length;
      j.rate = Math.round((network * 1000) / Math.max(1, Date.now() - started));
      await sleep(0);
    }
    j.signal.throwIfAborted();
    bundles.set(p.target, bundle);
    j.ready = true;
  }
  function reconcile(desired) {
    for (const [app, j] of jobs) {
      const p = desired.find((x) => x.app === app);
      if (
        !p?.running ||
        p.hold ||
        p.revision !== j.revision ||
        p.paused !== j.paused
      ) {
        j.controller.abort();
        jobs.delete(app);
        bundles.delete(j.target);
      }
    }
  }
  function pending(p) {
    if (!p.approval || !p.running || p.hold) return;
    let j = jobs.get(p.app);
    if (!j) {
      const controller = new AbortController();
      j = {
        controller,
        signal: controller.signal,
        revision: p.revision,
        target: p.target,
        paused: p.paused,
        tries: 0,
      };
      jobs.set(p.app, j);
    }
    if (j.ready) return;
    if (!busy && !p.paused && !(j.next > Date.now()) && !j.failed) {
      busy = true;
      prepare(p, j)
        .catch((e) => {
          if (j.signal.aborted) return;
          j.tries++;
          j.failed = !!e.space || j.tries >= 6;
          j.error = e.space
            ? e.message
            : j.failed
              ? "서명·정책 또는 전송 오류"
              : "전송 재시도 대기";
          j.next = Date.now() + Math.min(60000, 1000 * 2 ** j.tries);
        })
        .finally(() => {
          busy = false;
        });
    }
    return {
      revision: p.revision,
      status: j.failed ? "failed" : "recovering",
      logs: j.error || "",
      transfer: {
        bytes: j.bytes || 0,
        total: j.total || 0,
        rate: j.rate || 0,
        tries: j.tries,
      },
    };
  }
  return {
    pending,
    reconcile,
    bundles,
    get busy() {
      return busy;
    },
  };
}
