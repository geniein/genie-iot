import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
const dir = path.resolve(
  process.env.FLOW_RUNTIME_DIR || ".state/runtime-releases",
);
const registry = "https://registry.npmjs.org/";
const stable = /^(?:[4-9]|[1-9][0-9])\.\d{1,5}\.\d{1,5}$/;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
function check(ok, message, code = 409) {
  if (!ok) throw Object.assign(Error(message), { code });
}
const cache = new Map();
export function catalog() {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => n.endsWith(".json") && stable.test(n.slice(0, -5)))
    .flatMap((n) => {
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(dir, n)));
        const { version, sha256, engine, size } = meta;
        if (
          version + ".json" !== n ||
          !/^[a-f0-9]{64}$/.test(sha256) ||
          fs.statSync(path.join(dir, sha256 + ".nrpack")).size !== size
        )
          return [];
        return [{ version, sha256, engine, size }];
      } catch {
        return [];
      }
    })
    .sort((a, b) =>
      b.version.localeCompare(a.version, "en", { numeric: true }),
    );
}
async function get(url) {
  const u = new URL(url);
  check(
    u.origin === registry.slice(0, -1) && !u.username && !u.password,
    "공식 npm 주소만 허용됩니다.",
  );
  const res = await fetch(u, {
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  });
  check(res.ok, "npm에서 패키지를 가져올 수 없습니다.");
  return Buffer.from(await res.arrayBuffer());
}
export async function official() {
  const data = JSON.parse(await get(registry + "node-red"));
  return Object.keys(data.versions)
    .filter((v) => stable.test(v) && !data.versions[v].deprecated)
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
    .map((version) => ({
      version,
      engine: data.versions[version].engines?.node,
    }));
}
async function build(version) {
  check(
    typeof version === "string" && stable.test(version),
    "정식 Node-RED 버전만 선택하세요.",
    400,
  );
  const meta = JSON.parse(await get(registry + "node-red/" + version));
  check(
    meta.name === "node-red" && meta.version === version && !meta.deprecated,
    "배포할 수 없는 버전입니다.",
  );
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = fs.mkdtempSync(path.join(dir, "prepare-"));
  try {
    const pkg = {
      name: "flow-official-runtime",
      private: true,
      version: "1.0.0",
      dependencies: { "node-red": version },
    };
    fs.writeFileSync(tmp + "/package.json", JSON.stringify(pkg));
    await promisify(execFile)(
      "npm",
      [
        "install",
        "--package-lock-only",
        "--registry=" + registry,
        "--ignore-scripts",
        "--no-fund",
        "--no-audit",
        "--fetch-retries=1",
      ],
      { cwd: tmp, timeout: 180000 },
    );
    const lock = JSON.parse(fs.readFileSync(tmp + "/package-lock.json"));
    const red = lock.packages["node_modules/node-red"];
    check(
      red.version === version && red.integrity === meta.dist.integrity,
      "공식 Node-RED 무결성 불일치",
    );
    const files = {},
      pending = new Map();
    for (const [key, m] of Object.entries(lock.packages)) {
      if (!key || m.inBundle) continue;
      check(
        /^sha512-[A-Za-z0-9+/]{86}==$/.test(m.integrity) && m.resolved,
        "의존성 무결성 정보가 없습니다.",
      );
      const name = hash(m.integrity) + ".tgz";
      pending.set(name, { url: m.resolved, integrity: m.integrity });
      m.resolved = "file:" + name;
    }
    const queue = [...pending];
    let total = 0;
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        while (queue.length) {
          const [name, { url, integrity }] = queue.pop();
          const content = await get(url);
          check(
            "sha512-" +
              createHash("sha512").update(content).digest("base64") ===
              integrity,
            "의존성 검증 실패",
          );
          total += content.length;
          check(total <= 90 * 1024 * 1024, "런타임 크기 제한 초과");
          files[name] = content.toString("base64");
        }
      }),
    );
    const bytes = Buffer.from(
      JSON.stringify({
        pkg,
        lock,
        files: Object.fromEntries(
          Object.keys(files)
            .sort()
            .map((k) => [k, files[k]]),
        ),
      }),
    );
    const sha256 = hash(bytes),
      result = {
        version,
        engine: meta.engines?.node,
        sha256,
        size: bytes.length,
      };
    fs.writeFileSync(tmp + "/data", bytes);
    fs.renameSync(tmp + "/data", path.join(dir, sha256 + ".nrpack"));
    fs.writeFileSync(tmp + "/meta", JSON.stringify(result));
    fs.renameSync(tmp + "/meta", path.join(dir, version + ".json"));
    return result;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
export function prepare(version) {
  const existing = catalog().find((x) => x.version === version);
  if (existing) return existing;
  if (!cache.has(version)) {
    check(cache.size === 0, "다른 버전을 준비 중입니다.");
    cache.set(
      version,
      build(version).finally(() => cache.delete(version)),
    );
  }
  return cache.get(version);
}
export function streamRelease(d, res) {
  const target = d.runtimeRelease;
  check(
    target && d.running && catalog().some((x) => x.sha256 === target.sha256),
    "승인되지 않은 버전입니다.",
  );
  const stream = fs.createReadStream(path.join(dir, target.sha256 + ".nrpack"));
  stream.on("error", () => res.destroy());
  res.once("close", () => stream.destroy());
  res.setHeader("Content-Type", "application/octet-stream");
  stream.pipe(res);
}
if (path.resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  console.log(await prepare(process.argv[2]));
}
function audit(db, d, actor, event) {
  db.audit.unshift({
    time: Date.now(),
    team: d.team,
    app: d.app,
    name: d.name,
    actor,
    event,
  });
}
export function switchRuntime(db, user, input, reports) {
  check(user.role === "admin", "관리자만 변경할 수 있습니다.", 403);
  const d = db.devices.find((x) => x.id === input.id),
    r = reports.get(input.id);
  check(
    d &&
      !d.disabled &&
      !d.pendingApproval &&
      d.running &&
      d.generation === input.expected,
    "장치 상태를 다시 확인하세요.",
  );
  check(
    r?.releaseCapable &&
      r.runtimeDriver !== "docker" &&
      (d.hostKey || d.identity),
    "M27 호스팅 또는 인증서가 등록된 프로세스 Agent가 필요합니다.",
  );
  check(
    r.applied === d.generation &&
      Date.now() - r.seen < 8000 &&
      r.status === "실행 중" &&
      r.redVersion &&
      r.current === d.versions.length &&
      !r.stateError,
    "정상 적용된 장치에서만 전환할 수 있습니다.",
  );
  check(
    !d.editorHash &&
      !d.deployLocked &&
      !d.transfer &&
      !d.migration?.active &&
      !d.runtimeChange?.pending &&
      (!d.upgrade || d.upgrade.result || d.upgrade.expires <= Date.now()),
    "개발 모드, 배포 잠금 또는 진행 중인 작업을 확인하세요.",
  );
  check(
    ["switch", "rollback"].includes(input.action),
    "잘못된 작업입니다.",
    400,
  );
  const rollback = input.action === "rollback";
  const previous = d.runtimePrevious;
  if (rollback) check(previous, "복귀할 버전이 없습니다.");
  const target = rollback
    ? previous.release
    : catalog().find((x) => x.version === input.version);
  check(rollback || target, "먼저 공식 패키지를 준비하세요.");
  const version = rollback ? previous.version : target.version;
  check(version !== r.redVersion, "현재 실행 중인 버전입니다.");
  check(
    (r.activeRelease || null) === (d.runtimeRelease?.sha256 || null),
    "장치와 서버의 활성 버전이 일치하지 않습니다.",
  );
  if (target)
    check(
      catalog().some((x) => x.sha256 === target.sha256),
      "이전 패키지 파일을 확인하세요.",
    );
  const job = {
    id: randomBytes(24).toString("hex"),
    from: r.redVersion,
    prior: d.runtimeRelease || null,
    to: version,
    actor: user.name,
    time: Date.now(),
    pending: true,
    action: input.action,
    generation: ++d.generation,
  };
  d.runtimeRelease = target || null;
  d.runtimeChange = job;
  audit(
    db,
    d,
    user.name,
    "Node-RED " +
      (rollback ? "롤백" : "전환") +
      " 요청 · " +
      job.from +
      " → " +
      version,
  );
  return { id: job.id };
}
export function finishRuntime(db, d, r) {
  const job = d?.runtimeChange;
  if (
    !job?.pending ||
    r.applied !== job.generation ||
    d.generation !== job.generation
  )
    return false;
  const ok =
    !r.failure &&
    r.redVersion === job.to &&
    r.status === "실행 중" &&
    r.activeRelease === (d.runtimeRelease?.sha256 || null);
  if (!ok && !r.failure) return false;
  if (ok) d.runtimePrevious = { version: job.from, release: job.prior };
  else d.runtimeRelease = job.prior;
  const outcome = ok
    ? "success"
    : r.redVersion === job.from && r.status === "실행 중"
      ? "retained"
      : "failed";
  d.runtimeChange = {
    ...job,
    pending: false,
    finished: Date.now(),
    outcome,
    error: r.failure || "",
  };
  d.runtimeHistory = [d.runtimeChange, ...(d.runtimeHistory || [])].slice(
    0,
    30,
  );
  audit(
    db,
    d,
    "Agent",
    "Node-RED " +
      job.to +
      " · " +
      { success: "적용 완료", retained: "이전 버전 실행 중", failed: "실패" }[
        outcome
      ],
  );
  return true;
}
