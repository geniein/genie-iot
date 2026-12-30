import fs from "node:fs";
import path from "node:path";
import { createPublicKey, verify } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { digest, validVersion } from "./release.mjs";
const env = process.env;
const suffix = process.platform === "win32" ? ".exe" : "";
const home = path.resolve(env.UPDATE_HOME);
const original = path.resolve(
  env.AGENT_BINARY || "agent/target/release/flow-agent" + suffix,
);
const key = createPublicKey(fs.readFileSync(env.UPDATE_PUBLIC_KEY));
if (key.asymmetricKeyType !== "ed25519") throw Error("Ed25519 key required");
const source = env.UPDATE_SOURCE;
if (!source || (!source.startsWith("https://") && !path.isAbsolute(source)))
  throw Error("Set UPDATE_SOURCE to an HTTPS URL or absolute directory");
const target = process.platform + "-" + process.arch;
fs.mkdirSync(home, { recursive: true, mode: 0o700 });
const status = home + "/status.json";
const state = fs.existsSync(status)
  ? JSON.parse(fs.readFileSync(status))
  : { active: null, state: "idle" };
function atomic(file, data) {
  const tmp = file + ".tmp";
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, data, { mode: 0o700, flag: "wx", flush: true });
  fs.renameSync(tmp, file);
  if (process.platform === "win32") return;
  const fd = fs.openSync(home, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function save(update) {
  Object.assign(state, update);
  atomic(status, JSON.stringify(state));
}
async function get(version, file, max) {
  const relative = target + "/" + version + "/" + file;
  if (path.isAbsolute(source)) {
    const local = path.join(source, relative);
    if (fs.statSync(local).size > max) throw Error("size");
    return fs.readFileSync(local);
  }
  const res = await fetch(source.replace(/\/$/, "") + "/" + relative, {
    redirect: "error",
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw Error("download");
  let size = 0;
  const chunks = [];
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > max) throw Error("size");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function validate(bytes, version, install) {
  const envelope = JSON.parse(bytes);
  const payload = Buffer.from(envelope.payload, "base64");
  if (!verify(null, payload, key, Buffer.from(envelope.signature, "base64")))
    throw Error("signature");
  const m = JSON.parse(payload);
  if (
    m.format !== 1 ||
    m.component !== "flow-agent" ||
    m.version !== version ||
    m.platform !== process.platform ||
    m.arch !== process.arch ||
    !Number.isSafeInteger(m.size) ||
    m.size < 1 ||
    m.size > 128 * 1024 * 1024 ||
    !Number.isSafeInteger(m.expires) ||
    (install && m.expires < Date.now())
  )
    throw Error("manifest");
  return m;
}
function binary(version) {
  if (!version) return original;
  if (!validVersion(version)) throw Error("version");
  const file = home + "/" + version;
  const m = validate(fs.readFileSync(file + ".json"), version, false);
  if (digest(fs.readFileSync(file + suffix)) !== m.sha256)
    throw Error("integrity");
  return file + suffix;
}
function newer(v, old) {
  if (!validVersion(v) || !validVersion(old)) return false;
  const a = v.split(".").map(Number),
    b = old.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
let child,
  quitting = false,
  changing = false,
  watchdog,
  boot,
  timeReady = 0;
async function stop() {
  const p = child;
  if (!p || p.exitCode !== null || p.signalCode !== null) return;
  const closed = once(p, "exit");
  p.kill("SIGTERM");
  const kill = setTimeout(() => p.kill("SIGKILL"), 15000);
  try {
    await closed;
  } finally {
    clearTimeout(kill);
  }
}
function start() {
  if (quitting) return;
  boot = Date.now();
  timeReady = 0;
  child = spawn(binary(state.active), [], {
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...env, AGENT_UPDATE_STATUS: status },
  });
  const p = child;
  p.on("error", () => {
    if (!changing && !quitting) void recover();
  });
  p.on("exit", () => {
    if (!changing && !quitting) void recover();
  });
  const lines = createInterface({ input: p.stdout });
  lines.on("line", (line) => {
    if (p !== child || changing || quitting) return;
    try {
      const r = JSON.parse(line);
      if (state.state === "checking") {
        if (r.version !== state.active || !r.ready) {
          timeReady = 0;
          return;
        }
        timeReady ||= Date.now();
        if (Date.now() - timeReady >= 3000) {
          clearTimeout(watchdog);
          save({
            state: r.online ? "success" : "waiting",
            finished: r.online ? Date.now() : null,
          });
        }
      } else if (state.state === "waiting") {
        if (r.ready && r.online && r.version === state.active)
          save({ state: "success", finished: Date.now() });
      } else if (
        r.request?.id &&
        r.request.id !== state.id &&
        r.request.expires > Date.now() &&
        r.ready &&
        r.online
      )
        void install(r.request, r.version);
    } catch (e) {
      console.error("Agent status error", e.message);
    }
  });
  if (state.state === "checking")
    watchdog = setTimeout(() => void recover(), 60000);
}
async function recover() {
  if (changing || quitting) return;
  if (state.state !== "checking") {
    process.exitCode = 1;
    return;
  }
  changing = true;
  clearTimeout(watchdog);
  await stop();
  save({ active: state.previous, state: "rollback", finished: Date.now() });
  changing = false;
  start();
}
async function install(job, current) {
  changing = true;
  const version = job.version;
  try {
    save({ id: job.id, version, state: "downloading", finished: null });
    if (!newer(version, current)) throw Error("version");
    const manifest = await get(version, "release.json", 16384);
    const m = validate(manifest, version, true);
    if (job.sha256 && job.sha256 !== m.sha256) throw Error("release changed");
    const free = fs.statfsSync(home);
    if (free.bavail * free.bsize < 2 * m.size) throw Error("space");
    const data = await get(version, "flow-agent", m.size);
    if (m.size !== data.length || m.sha256 !== digest(data))
      throw Error("integrity");
    atomic(home + "/" + version + suffix, data);
    atomic(home + "/" + version + ".json", manifest);
    const output = execFileSync(binary(version), ["--version"], {
      timeout: 5000,
      encoding: "utf8",
      env: {},
      maxBuffer: 1024,
    }).trim();
    if (output !== "flow-agent " + version || job.expires <= Date.now())
      throw Error("version");
    if (quitting) return;
    await stop();
    save({ active: version, previous: state.active, state: "checking" });
    changing = false;
    start();
  } catch (e) {
    console.error("Update rejected:", e.message);
    save({ state: "rejected", finished: Date.now() });
    changing = false;
    if (child?.exitCode !== null || child?.signalCode !== null)
      process.exitCode = 1;
  }
}
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    quitting = true;
    clearTimeout(watchdog);
    await stop();
    process.exit(0);
  });
if (state.state === "checking")
  save({ active: state.previous, state: "rollback", finished: Date.now() });
if (state.state === "downloading")
  save({ state: "rejected", finished: Date.now() });
start();
