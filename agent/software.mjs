import { hostManager } from "./native.mjs";
import {
  environment,
  materialize,
  transfers,
  validateTarget,
  sweep,
} from "./delivery.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { verifyPackage, digest } from "./software-package.mjs";
import { request } from "./archive.mjs";
const exec = promisify(execFile);
const engines = {
  native: "/flow-app",
  node: "node",
  python: "python3",
  java: "java",
  dotnet: "dotnet",
};
async function docker(...args) {
  const extra = typeof args[0] === "object" ? args.shift() : {};
  const { stdout } = await exec("docker", args, {
    timeout: 20000,
    maxBuffer: 1024 * 1024,
    env: {
      ...extra,
      ...Object.fromEntries(
        ["PATH", "HOME", "USERPROFILE", "SystemRoot"].map((k) => [
          k,
          process.env[k],
        ]),
      ),
    },
  });
  return stdout.trim();
}
async function inspect(name) {
  try {
    return JSON.parse(
      await docker("container", "inspect", "--format", "{{json .}}", name),
    );
  } catch (e) {
    if (/No such (object|container)/i.test(e.stderr)) return null;
    throw e;
  }
}
export function manager(policy, token, download, root = os.homedir()) {
  const owner = digest(token).slice(0, 24);
  const prefix = "flow-app-" + owner + "-";
  const states = new Map();
  async function owned(name) {
    const c = await inspect(name);
    if (c && c.Config.Labels["flow.owner"] !== owner)
      throw Error("소유권 오류");
    return c;
  }
  async function remove(name) {
    const c = await owned(name);
    if (c) {
      await docker("rm", "-f", "-v", c.Id);
      const key = c.Config.Labels["flow.file"];
      if (/^[a-zA-Z0-9]{6}$/.test(key)) {
        const dir = path.join(os.homedir(), prefix + key);
        if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
          fs.rmSync(path.join(dir, "app"), { force: true });
          fs.rmSync(path.join(dir, "files"), { recursive: true, force: true });
          fs.rmdirSync(dir);
        }
      }
    }
  }
  async function install(p, name, rule) {
    const bundle = await download(p.target).catch(() => {
      throw Object.assign(Error(), { retryable: true });
    });
    const bytes = p.approval ? null : verifyPackage(bundle, policy.publicKey);
    const m = bundle.manifest;
    if (
      m.sha256 !== p.sha256 ||
      m.version !== p.version ||
      m.app !== p.app ||
      m.arch !== process.arch ||
      m.runtime !== rule.runtime ||
      !/^sha256:[a-f0-9]{64}$/.test(rule.image)
    )
      throw Error("장치 정책 불일치");
    const image = JSON.parse(
      await docker("image", "inspect", "--format", "{{json .}}", rule.image),
    );
    if (
      image.Os !== "linux" ||
      image.Architecture !==
        (process.arch === "x64" ? "amd64" : process.arch) ||
      image.Config.Volumes
    )
      throw Error("이미지 정책 불일치");
    const dir = fs.mkdtempSync(path.join(os.homedir(), prefix));
    const temp = name + "-next";
    try {
      const src = path.join(dir, bytes ? "app" : "files"),
        dst = bytes ? "/flow-app" : "/flow-bundle",
        entry = bytes ? dst : dst + "/" + m.entry;
      if (bytes) {
        fs.writeFileSync(path.join(dir, "app"), bytes, { mode: 0o555 });
        fs.chmodSync(path.join(dir, "app"), 0o555);
      } else
        await materialize(
          p,
          bundle,
          rule,
          policy.publicKey,
          path.join(root, "transfer"),
          src,
          download,
        );
      await remove(temp);
      await docker(
        environment(rule),
        "create",
        ...Object.keys(environment(rule)).flatMap((k) => ["--env", k]),
        ...(bytes ? [] : ["--workdir", dst]),
        "--name",
        temp,
        "--label",
        "flow.owner=" + owner,
        "--label",
        "flow.target=" + p.target,
        "--label",
        "flow.file=" + dir.slice(-6),
        "--mount",
        "type=bind,src=" + src + ",dst=" + dst + ",readonly",
        "--network",
        "none",
        "--user",
        "65532:65532",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--read-only",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,size=16m",
        "--memory",
        "128m",
        "--cpus",
        "0.5",
        "--pids-limit",
        "64",
        "--log-driver",
        "local",
        "--log-opt",
        "max-size=1m",
        "--log-opt",
        "max-file=2",
        "--entrypoint",
        m.runtime === "native" ? entry : engines[m.runtime],
        rule.image,
        ...(m.runtime === "java" ? ["-jar"] : []),
        ...(m.runtime === "native" ? [] : [entry]),
      );
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
  }
  async function apply(p) {
    const { app, revision } = p;
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(app)) throw Error();
    const name = prefix + digest(app).slice(0, 20);
    const old = name + "-old",
      temp = name + "-next";
    const rule = Object.hasOwn(policy.apps, app) && policy.apps[app];
    let s = states.get(app);
    const fresh = s?.revision !== revision;
    if (fresh) {
      s = { revision, retries: 0 };
      states.set(app, s);
    }
    if (p.remove || !rule) {
      for (const n of [name, temp, old]) await remove(n);
      return { revision, status: p.remove ? "removed" : "failed" };
    }
    const limit = Number.isInteger(rule.restartLimit)
      ? Math.max(0, Math.min(8, rule.restartLimit))
      : 3;
    let c = await owned(name);
    if (!c && (await owned(old))) {
      await docker("rename", old, name);
      c = await owned(name);
    }
    if (!p.running) {
      if (c?.State.Running) await docker("stop", "-t", "3", name);
      return { revision, status: "stopped" };
    }
    if (s.failed) return s.failed;
    try {
      if (
        c?.Config.Labels["flow.target"] !== p.target ||
        c.Image !== rule.image
      ) {
        await install(p, name, rule);
        await remove(old);
        if (c) {
          if (c.State.Running) await docker("stop", "-t", "3", name);
          await docker("rename", name, old);
        }
        await docker("rename", temp, name);
        await docker("start", name);
        s.started = Date.now();
      } else if (!c.State.Running || fresh) {
        if (!fresh && ++s.retries > limit) throw Error("재시작 한도 초과");
        await docker("restart", "-t", "3", name);
        s.started = Date.now();
      }
      c = await owned(name);
      // apply runs only after the preceding report is acknowledged. Docker's
      // bounded local log survives a network outage while the container runs.
      const options = {
        timeout: 6000,
        maxBuffer: 5 * 1024 * 1024,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          SystemRoot: process.env.SystemRoot,
        },
      };
      const args = ["logs", "--timestamps"];
      if (s.cursor) args.push("--since", s.cursor);
      const stream = await exec("docker", [...args, name], options).catch(
        () => null,
      );
      const events = [];
      if (stream) {
        let output = stream.stdout + "\n" + stream.stderr;
        for (const v of Object.values(environment(rule)))
          if (v) output = output.replaceAll(v, "••••");
        const lines = output
          .split("\n")
          .filter((x) => /^\d{4}-\d\d-\d\dT[0-9:.]+Z /.test(x))
          .sort();
        let size = 0;
        for (const line of lines) {
          const timestamp = line.split(" ", 1)[0];
          if (s.cursor && timestamp <= s.cursor) continue;
          const row = line.slice(0, 2000);
          const bytes = Buffer.byteLength(JSON.stringify(row));
          if (events.length && (size + bytes > 12500 || events.length >= 100))
            break;
          events.push(row);
          size += bytes;
        }
        if (events.length) s.cursor = events.at(-1).split(" ", 1)[0];
        if (lines.length) s.tail = lines.slice(-30).join("\n").slice(-3000);
      }
      const logs = s.tail || "";
      if (!c.State.Running && s.retries >= limit)
        throw Error("시작 실패 " + logs);
      if (
        c.State.Health?.Status === "starting" &&
        Date.now() - s.started > 90000
      )
        throw Error("상태 검사 시간 초과");
      const ready =
        c.State.Running &&
        Date.now() - s.started >= 5000 &&
        (!c.State.Health || c.State.Health.Status === "healthy");
      if (c.State.Health?.Status === "unhealthy") throw Error("상태 검사 실패");
      if (ready && (await owned(old))) await remove(old);
      const [cpu, memory] = (
        await docker(
          "stats",
          "--no-stream",
          "--format",
          "{{.CPUPerc}}|{{.MemUsage}}",
          name,
        ).catch(() => "")
      ).split("|");
      return {
        revision,
        status: ready ? "running" : "recovering",
        logs,
        events,
        cpu,
        memory,
        retries: s.retries,
      };
    } catch (e) {
      if (e.retryable)
        return { revision, status: "recovering", logs: "전송 재개 대기" };
      await remove(temp);
      if (await owned(old)) {
        await remove(name);
        await docker("rename", old, name);
        await docker("start", name);
        s.restored = true;
      } else if (
        (await owned(name))?.State.Running === false &&
        c?.Config.Labels["flow.target"] !== p.target
      )
        await remove(name);
      return (s.failed = {
        revision,
        status: "failed",
        retries: s.retries,
        logs:
          (s.restored ? "이전 컨테이너 재시작 · " : "") +
          String(e.message).slice(-1000),
      });
    }
  }
  async function cleanup(keep = []) {
    const names = (
      await docker(
        "ps",
        "-a",
        "--filter",
        "label=flow.owner=" + owner,
        "--format",
        "{{.Names}}",
      )
    ).split("\n");
    for (const n of names)
      if (
        n.startsWith(prefix) &&
        !keep.some(
          (app) =>
            n === prefix + digest(app).slice(0, 20) ||
            n === prefix + digest(app).slice(0, 20) + "-old",
        )
      )
        await remove(n);
  }
  return { apply, cleanup };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const policy = JSON.parse(fs.readFileSync(process.argv[2]));
  const allowed = Object.entries(policy.apps).map(
    ([app, r]) => app + "/" + r.runtime,
  );
  const root = fs
    .statSync(process.argv[3], { throwIfNoEntry: false })
    ?.isDirectory()
    ? process.argv[3]
    : path.dirname(process.argv[3]);
  const base = path.join(root, "transfer");
  const snapshot = path.join(root, "app-stable.json");
  const status = path.join(root, "app-status.json");
  const owner = digest(process.env.DEVICE_TOKEN);
  let done = false,
    reports = [],
    saved = new Map(),
    lastSweep = 0;
  const queue = transfers(base, policy, async (id, index, signal) => {
    if (done) throw Error();
    return request(
      id,
      "software",
      index == null ? undefined : { index },
      signal,
    );
  });
  const download = async (id, index) => {
    if (done) throw Error();
    if (index == null && queue.bundles.has(id)) return queue.bundles.get(id);
    if (!online) throw Error();
    return request(id, "software", index == null ? undefined : { index });
  };
  const native = hostManager(policy, root, download);
  const worker = Object.values(policy.apps).some((r) => r.runtime !== "host")
    ? manager(policy, process.env.DEVICE_TOKEN, download, root)
    : null;
  const cleanup = async (keep = []) => {
    await native.cleanup(keep);
    await worker?.cleanup(keep);
  };
  function write(file, value) {
    const json = JSON.stringify(value);
    if (
      file === snapshot &&
      fs.existsSync(file) &&
      fs.readFileSync(file, "utf8") === json
    )
      return;
    fs.writeFileSync(file + ".tmp", json, {
      mode: 0o600,
      flush: file === snapshot,
    });
    fs.renameSync(file + ".tmp", file);
  }
  function save() {
    write(snapshot, { owner, apps: [...saved.values()] });
  }
  try {
    const data = JSON.parse(fs.readFileSync(snapshot));
    if (data.owner === owner)
      for (const { plan, bundle } of data.apps) {
        const rule = policy.apps[plan.app];
        if (!plan.running || plan.remove || !rule?.offlineStart) continue;
        validateTarget(plan, bundle, rule, policy.publicKey);
        saved.set(plan.app, { plan, bundle });
      }
  } catch {}
  let online = false,
    boot = true,
    lastDesired = [];
  process.stdin.resume();
  for (const [emitter, event] of [
    [process.stdin, "end"],
    [process, "SIGTERM"],
    [process, "SIGINT"],
  ])
    emitter.once(event, () => {
      done = true;
      queue.reconcile([]);
      process.stdin.pause();
    });
  while (!done) {
    try {
      if (fs.statSync(process.argv[3], { throwIfNoEntry: false })?.isFile())
        process.env.DEVICE_CERT = process.argv[3];
      let desired;
      try {
        const reply = await request(null, "software", {
          arch: process.arch,
          allowed,
          v2: true,
          transferControl: true,
          platform: process.platform,
          approvals: Object.values(policy.apps).flatMap((r) =>
            Array.isArray(r.approvals) ? r.approvals : [],
          ),
          reports,
        });
        desired = reply.desired;
        native.ack(reports);
        online = true;
        boot = false;
        lastDesired = desired;
      } catch (e) {
        online = false;
        if (e.status === 403) {
          saved.clear();
          queue.reconcile([]);
          lastDesired = [];
          boot = false;
          reports = [];
          try {
            save();
          } finally {
            await cleanup();
          }
          write(status, { at: Date.now(), rows: [] });
          throw e;
        }
        if (
          ![
            "ENOTFOUND",
            "ETIMEDOUT",
            "ECONNREFUSED",
            "ECONNRESET",
            "EAI_AGAIN",
            "EHOSTUNREACH",
            "ENETUNREACH",
            "ENETDOWN",
            "ABORT_ERR",
          ].includes(e.code)
        )
          throw e;
        if (boot) lastDesired = [...saved.values()].map((x) => x.plan);
        desired = lastDesired;
      }
      if (done) break;
      queue.reconcile(desired);
      if (online) {
        for (const name of saved.keys())
          if (!desired.some((p) => p.app === name && (p.running || p.hold)))
            saved.delete(name);
        await cleanup(desired.map((p) => p.app));
        try {
          save();
        } catch {
          console.error("앱 상태 기록 실패");
        }
      }
      const rows = [],
        next = [];
      for (const p of desired) {
        if (done || p.hold) continue;
        const rule = policy.apps[p.app],
          prior = saved.get(p.app);
        if (
          !online &&
          (!rule?.offlineStart || prior?.plan.revision !== p.revision)
        )
          continue;
        if (!online) queue.bundles.set(p.target, prior.bundle);
        let report;
        try {
          report = online ? queue.pending(p) : null;
          if (
            report?.transfer &&
            prior &&
            rule?.offlineStart &&
            prior.plan.target !== p.target &&
            prior.plan.running
          ) {
            queue.bundles.set(prior.plan.target, prior.bundle);
            await (rule.runtime === "host" ? native : worker).apply(prior.plan);
          }
          if (!report)
            report = await (rule?.runtime === "host" ? native : worker).apply(
              p,
            );
          if (
            report.status === "running" &&
            rule?.offlineStart &&
            p.approval &&
            queue.bundles.has(p.target)
          ) {
            saved.set(p.app, { plan: p, bundle: queue.bundles.get(p.target) });
          }
        } catch {
          report = {
            revision: p.revision,
            status: "failed",
            logs: "앱 상태 확인 실패",
          };
        }
        next.push(report);
        rows.push({
          name: p.app,
          version: p.version,
          status: report.status,
          percent: report.transfer?.total
            ? Math.floor((100 * report.transfer.bytes) / report.transfer.total)
            : null,
          paused: !!p.paused,
          retries: report.retries || 0,
        });
      }
      if (online) {
        reports = next;
        save();
        if (Date.now() - lastSweep > 3600000) {
          lastSweep = Date.now();
          sweep(
            base,
            new Set(
              [...desired, ...Array.from(saved.values(), (x) => x.plan)].map(
                (p) => p.approval,
              ),
            ),
            /^[a-f0-9]{64}$/,
          );
        }
      } else {
        for (const r of next)
          reports = [...reports.filter((x) => x.revision !== r.revision), r];
      }
      if (online || rows.length) write(status, { at: Date.now(), rows });
    } catch (e) {
      console.error("Software sync:", e.message);
    }
    for (let i = 0, n = queue.busy ? 4 : 16; i < n && !done; i++)
      await sleep(250);
  }
  await cleanup();
}
