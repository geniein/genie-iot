import fs from "node:fs/promises";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { pipeline } from "node:stream/promises";
import { hash } from "./fleet.mjs";
import { log } from "./operations.mjs";
const exec = promisify(execFile);
export const stateDir = (d) =>
  d.runtimeDir
    ? path.join(process.env.STATE || ".state", "migration-" + d.runtimeDir)
    : process.env.STATE || ".state";
async function seed(d) {
  const key = d.hostKey.slice(0, 16);
  const source = path.resolve(stateDir(d), key);
  const m = d.migration;
  const target = path.resolve(stateDir({ ...d, runtimeDir: m.key }), key);
  const backup = path.join(target, "source");
  const name = "fp-red-" + hash(target).slice(0, 24) + "-data";
  const image = m.config.digest || "flow-platform-runtime:0.7";
  const { stdout } = await exec(
    "docker",
    ["image", "inspect", "--format", "{{.Id}}", image],
    { timeout: 5000 },
  );
  const digest = stdout.trim();
  if (!/^sha256:[0-9a-f]{64}$/.test(digest))
    throw Error("런타임 이미지 확인 실패");
  await fs.mkdir(backup, { recursive: true, mode: 0o700 });
  const files = await fs.readdir(source);
  for (const file of files.filter((f) =>
    /^(flows(_cred)?\.json|\.config\.[a-zA-Z0-9.-]+\.json|context|lib|projects|package(-lock)?\.json)$/.test(
      f,
    ),
  )) {
    await fs.cp(path.join(source, file), path.join(backup, file), {
      recursive: true,
      filter: async (src) => {
        const s = await fs.lstat(src);
        if (!s.isFile() && !s.isDirectory())
          throw Error("사용자 데이터에 특수 파일이 있습니다.");
        return true;
      },
    });
  }
  await fs.access(path.join(backup, "flows.json"));
  await fs.writeFile(path.join(backup, ".version"), String(d.versions.length));
  const tar = spawn("tar", ["-C", backup, "-cf", "-", "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    timeout: 30000,
  });
  const docker = spawn(
    "docker",
    [
      "run",
      "--rm",
      "--pull=never",
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--user",
      "1000:1000",
      "-i",
      "--mount",
      "type=volume,source=" + name + ",target=/data",
      "--entrypoint",
      "tar",
      digest,
      "--no-same-owner",
      "-C",
      "/data",
      "-xf",
      "-",
    ],
    { timeout: 35000 },
  );
  const finish = (p) =>
    new Promise((resolve, reject) => {
      p.stderr.resume();
      p.on("error", reject);
      p.on("close", (code) =>
        code === 0 ? resolve() : reject(Error("이관 파일 복사 실패")),
      );
    });
  await Promise.all([
    finish(tar),
    finish(docker),
    pipeline(tar.stdout, docker.stdin),
  ]);
  return digest;
}
export async function stepMigration(d, r, children) {
  const m = d.migration;
  const now = Date.now();
  const ack = r?.applied === d.generation && now - r.seen < 8000;
  const expired = now - m.started > 90000;
  if (m.phase === "stopping") {
    if (!expired && (!ack || r.status !== "중지됨")) return false;
    if (expired) {
      m.phase = "failed";
      m.active = false;
      d.running = true;
    } else m.phase = "copying";
  } else if (m.phase === "copying" || m.phase === "reverting") {
    const child = children.get(d.id);
    if (child) {
      child.kill("SIGTERM");
      return false;
    }
    if (m.phase === "copying") {
      try {
        const digest = await seed(d);
        Object.assign(d, m.config, {
          digest,
          driver: "docker",
          size: m.config.size || "small",
          runtimeDir: m.key,
        });
        m.phase = "checking";
        m.started = now;
      } catch {
        m.phase = "failed";
        m.active = false;
      }
    } else {
      delete d.driver;
      delete d.runtimeDir;
      delete d.network;
      delete d.stack;
      delete d.digest;
      delete d.size;
      m.phase = "rolledBack";
      m.active = false;
    }
    d.running = true;
  } else if (m.phase === "checking") {
    if (
      ack &&
      !r.failure &&
      r.status === "실행 중" &&
      r.runtimeDriver === "docker" &&
      r.current === d.versions.length
    ) {
      m.phase = "done";
      m.active = false;
      return true;
    }
    if (!expired && !(ack && r.failure)) return false;
    m.phase = "reverting";
    d.running = false;
  } else return false;
  d.generation++;
  return true;
}
