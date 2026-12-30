import path from "node:path";
import fs from "node:fs";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { environment, materialize } from "./delivery.mjs";

import { promisify } from "node:util";
const run = promisify(execFile),
  win = process.platform === "win32";
function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid === 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== "ESRCH";
  }
}
async function stop(item) {
  const c = item?.child;
  if (!c?.pid) return;
  if (win) {
    if (c.exitCode === null && !c.signalCode) {
      await run(
        path.join(process.env.SystemRoot, "System32", "taskkill.exe"),
        ["/PID", String(c.pid), "/T", "/F"],
        { timeout: 5000 },
      ).catch(() => {});
      if (c.exitCode === null && !c.signalCode) c.kill();
    }
  } else {
    const group = -c.pid;
    if (!alive(group)) return;
    try {
      process.kill(group, "SIGTERM");
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
    for (let i = 0; i < 30 && alive(group); i++) await wait(100);
    if (alive(group))
      try {
        process.kill(group, "SIGKILL");
      } catch (e) {
        if (e.code !== "ESRCH") throw e;
      }
  }
  for (let i = 0; i < 20 && alive(win ? c.pid : -c.pid); i++) await wait(50);
  if (alive(win ? c.pid : -c.pid)) throw Error("프로세스 종료 확인 실패");
}
function healthConfig(rule) {
  if (rule.healthPort == null) return null;
  if (
    !Number.isInteger(rule.healthPort) ||
    rule.healthPort < 1 ||
    rule.healthPort > 65535 ||
    !/^\/[a-z0-9_./-]*$/i.test(rule.healthPath || "/")
  )
    throw Error("상태 확인 정책 오류");
  return "http://127.0.0.1:" + rule.healthPort + (rule.healthPath || "/");
}
async function healthy(rule) {
  const url = healthConfig(rule);
  if (!url) return true;
  try {
    const r = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(1500),
    });
    await r.body?.cancel();
    return r.ok;
  } catch {
    return false;
  }
}
async function usage(pid) {
  try {
    if (win) {
      const { stdout } = await run(
        path.join(process.env.SystemRoot, "System32", "tasklist.exe"),
        ["/FI", "PID eq " + pid, "/FO", "CSV", "/NH"],
        { timeout: 1500 },
      );
      return { memory: stdout.trim().split('","').at(-1).replaceAll('"', "") };
    }
    const { stdout } = await run(
      "/bin/ps",
      ["-p", String(pid), "-o", "%cpu=,rss="],
      { timeout: 1500 },
    );
    const [cpu, kb] = stdout.trim().split(/\s+/);
    return { cpu: cpu + "%", memory: (Number(kb) / 1024).toFixed(1) + " MiB" };
  } catch {
    return {};
  }
}
function valid(file) {
  const fd = fs.openSync(file, "r");
  const header = Buffer.alloc(4);
  try {
    fs.readSync(fd, header);
  } finally {
    fs.closeSync(fd);
  }
  const tag = header.toString("hex");
  return process.platform === "linux"
    ? tag === "7f454c46"
    : process.platform === "win32"
      ? tag.startsWith("4d5a")
      : process.platform === "darwin" &&
        ["cffaedfe", "cafebabe", "cafebabf"].includes(tag);
}
function discard(item) {
  if (item?.dir) fs.rmSync(item.dir, { recursive: true, force: true });
}
export function hostManager(policy, root, download) {
  const states = new Map();
  const home = path.join(root, "host-apps");
  const journals = new Map();
  function journal(app) {
    if (journals.has(app)) return journals.get(app);
    const file = path.join(home, app + ".events");
    let rows = [],
      size = 0;
    try {
      if (fs.statSync(file).size <= 1048576)
        rows = JSON.parse(fs.readFileSync(file, "utf8"))
          .filter((x) => typeof x === "string")
          .slice(-512);
    } catch {}
    const flush = () => {
      try {
        if (!rows.length) {
          fs.rmSync(file, { force: true });
          return;
        }
        while (Buffer.byteLength(JSON.stringify(rows)) > 1048576)
          rows.splice(0, Math.ceil(rows.length / 4));
        fs.writeFileSync(file + ".tmp", JSON.stringify(rows), { mode: 0o600 });
        fs.renameSync(file + ".tmp", file);
      } catch {}
    };
    const j = {
      push(line) {
        rows.push(line);
        if (rows.length > 512) rows.shift();
      },
      batch() {
        flush();
        size = 0;
        return rows
          .slice(0, 100)
          .filter(
            (x) => (size += Buffer.byteLength(JSON.stringify(x))) < 11000,
          );
      },
      ack(events) {
        if (!events?.length) return;
        const i = rows.indexOf(events.at(-1));
        if (i >= 0) {
          rows.splice(0, i + 1);
          flush();
        }
      },
      flush,
    };
    journals.set(app, j);
    return j;
  }
  function ack(reports) {
    for (const [app, state] of states) {
      const r = reports.find((x) => x.revision === state.rev);
      if (r?.events) journal(app).ack(r.events);
    }
  }
  const launch = async (item, rule) => {
    if (!valid(item.file)) throw Error("대상 OS의 실행 파일 형식이 아닙니다.");
    const env = environment(rule);
    const pidfile = path.join(home, item.app + ".pid");
    if (fs.existsSync(pidfile)) {
      const pid = Number(fs.readFileSync(pidfile, "utf8"));
      if (pid > 0 && alive(win ? pid : -pid))
        throw Object.assign(Error("기존 앱 실행 중 · 중복 실행 차단"), {
          duplicate: true,
        });
    }
    const data = path.join(root, "app-data", item.app);
    fs.mkdirSync(data, { recursive: true, mode: 0o700 });
    env.APP_DATA_DIR = path.resolve(data);
    healthConfig(rule);
    if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
    const child = spawn(item.file, [], {
      cwd: item.dir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
      detached: !win,
    });
    item.child = child;
    item.started = Date.now();
    const log = (data) => {
      let text = String(data).slice(-2000);
      for (const v of Object.values(env))
        if (v) text = text.replaceAll(v, "••••");
      const timestamp = new Date().toISOString();
      for (const line of text.trim().split(/\r?\n/).filter(Boolean))
        journal(item.app).push(timestamp + " " + line.slice(0, 1400));
      item.logs = (
        item.logs +
        "\n" +
        new Date().toISOString() +
        " " +
        text.trim()
      ).slice(-3000);
    };
    child.stdout.on("data", log);
    child.stderr.on("data", log);
    await once(child, "spawn");
    try {
      fs.writeFileSync(pidfile, String(child.pid), {
        mode: 0o600,
        flush: true,
      });
    } catch (e) {
      await stop(item);
      throw e;
    }
    item.misses = 0;
    item.retryAt = 0;
    child.on("error", () => {});
  };
  async function apply(p) {
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(p.app)) throw Error();
    const rule = Object.hasOwn(policy.apps, p.app) && policy.apps[p.app];
    if (!rule || rule.runtime !== "host" || process.getuid?.() === 0)
      throw Error("네이티브 실행 정책 확인 필요");
    const { revision } = p;
    let state = states.get(p.app);
    if (!state) {
      state = {};
      states.set(p.app, state);
    }
    const fresh = revision !== state.rev;
    if (fresh) Object.assign(state, { rev: revision, count: 0, failed: false });
    if (!p.running) {
      await stop(state.active);
      if (p.remove) {
        discard(state.active);
        discard(state.old);
        states.delete(p.app);
        journals.delete(p.app);
        fs.rmSync(path.join(home, p.app + ".events"), { force: true });
      }
      return { revision, status: p.remove ? "removed" : "stopped" };
    }
    if (state.failed) return state.failed;
    const limit = Math.min(
      8,
      Math.max(0, Number.isInteger(rule.restartLimit) ? rule.restartLimit : 3),
    );
    try {
      if (
        !Array.isArray(rule.approvals) ||
        !rule.approvals.includes(p.approval)
      )
        throw Error("현장 승인 필요");
      if (fresh || !state.active || state.active.target !== p.target) {
        fs.mkdirSync(home, { recursive: true, mode: 0o700 });
        const bundle = await download(p.target).catch(() => {
          throw Object.assign(Error("다운로드 재시도"), { retryable: true });
        });
        const dir = fs.mkdtempSync(path.join(home, "release-"));
        let file;
        try {
          file = await materialize(
            p,
            bundle,
            rule,
            policy.publicKey,
            path.join(root, "transfer"),
            dir,
            download,
          );
          if (!valid(file)) throw Error("네이티브 파일 형식 오류");
          environment(rule);
          healthConfig(rule);
        } catch (e) {
          discard({ dir });
          throw e;
        }
        await stop(state.active);
        if (state.active?.stable) {
          discard(state.old);
          state.old = state.active;
        } else discard(state.active);
        state.active = { app: p.app, dir, file, target: p.target, logs: "" };
        await launch(state.active, rule);
      }
      const a = state.active;
      let ok = a.child.exitCode === null && !a.child.signalCode;
      if (ok && Date.now() - a.started >= 5000) {
        ok = await healthy(rule);
        a.misses = ok ? 0 : a.misses + 1;
        if (!ok && a.misses < 3)
          return {
            revision,
            status: "recovering",
            logs: "상태 검사 실패 " + a.misses + "/3",
          };
      }
      if (!ok) {
        await stop(a);
        if (!a.retryAt)
          a.retryAt = Date.now() + Math.min(60000, 1000 * 2 ** state.count);
        if (state.count < limit && Date.now() < a.retryAt)
          return {
            revision,
            status: "recovering",
            logs: "재시작 대기",
            retries: state.count,
          };
        if (state.count >= limit) throw Error("재시도 한도 초과");
        state.count++;
        await launch(a, rule);
      }
      const age = Date.now() - a.started;
      if (age >= 5000) {
        a.stable = true;
        discard(state.old);
        state.old = null;
      }
      if (age >= 300000) state.count = 0;
      return {
        revision,
        status: age >= 5000 ? "running" : "recovering",
        logs: a.logs,
        events: journal(p.app).batch(),
        ...(await usage(a.child.pid)),
        retries: state.count,
      };
    } catch (e) {
      if (e.retryable) {
        state.rev = null;
        return {
          revision,
          status: "recovering",
          logs: "다운로드 중단 · 자동 재개 대기",
        };
      }
      let logs =
        e.space || e.duplicate
          ? e.message
          : "실행 실패 · 정책, 서명 및 실행 형식을 확인하세요.";
      if (state.old) {
        await stop(state.active);
        discard(state.active);
        state.active = state.old;
        state.old = null;
        await launch(state.active, rule);
        logs += " 이전 버전 재시작";
      }
      return (state.failed = {
        revision,
        status: "failed",
        retries: state.count,
        logs,
      });
    }
  }
  async function cleanup(keep = []) {
    for (const [name, state] of states)
      if (!keep.includes(name)) {
        await stop(state.active);
        discard(state.active);
        discard(state.old);
        journals.get(name)?.flush();
        states.delete(name);
      }
  }
  return { apply, cleanup, ack };
}
