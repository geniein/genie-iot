import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import { check, log } from "./operations.mjs";
import { execute, token, hash } from "./fleet.mjs";
import { stateDir } from "./migration.mjs";

const exec = promisify(execFile);
const docker = (...args) =>
  exec("docker", args, { timeout: 45000, maxBuffer: 1048576 });
export function profiles() {
  return fs
    .readdirSync("agent/profiles", { withFileTypes: true })
    .filter((x) => x.isDirectory() && /^[a-zA-Z0-9_-]{1,48}$/.test(x.name))
    .flatMap(({ name }) => {
      try {
        const base = "agent/profiles/" + name + "/";
        const pkg = JSON.parse(fs.readFileSync(base + "package.json"));
        const lock = JSON.parse(fs.readFileSync(base + "package-lock.json"));
        const packages = Object.keys(pkg.dependencies || {}).map(
          (k) => k + "@" + lock.packages["node_modules/" + k].version,
        );
        if (name.startsWith("pkg-")) {
          const review = JSON.parse(fs.readFileSync(base + "review.json"));
          return [{ name, packages, review }];
        }
        return [{ name, packages }];
      } catch {
        return [];
      }
    });
}
function sourceVolume(d) {
  return d.volumeId
    ? "fp-data-" + d.volumeId
    : "fp-red-" +
        hash(path.resolve(stateDir(d), d.hostKey.slice(0, 16))).slice(0, 24) +
        "-data";
}
async function copyVolume(source, id) {
  const dest = "fp-data-" + id;
  try {
    await docker("volume", "inspect", source);
    await docker(
      "volume",
      "create",
      "--label",
      "io.flowplatform.managed=true",
      dest,
    );
    await docker(
      "run",
      "--rm",
      "--pull=never",
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--pids-limit",
      "16",
      "--memory",
      "192m",
      "--user",
      "1000:1000",
      "--mount",
      "type=volume,source=" + source + ",target=/source,readonly",
      "--mount",
      "type=volume,source=" + dest + ",target=/data",
      "--entrypoint",
      "cp",
      "flow-platform-runtime:0.7",
      "-a",
      "--no-preserve=ownership",
      "/source/.",
      "/data/",
    );
  } catch {
    await docker("volume", "rm", dest).catch(() => {});
    check(
      false,
      "볼륨 복사에 실패했습니다. 원본 볼륨과 기본 런타임 이미지를 확인하세요.",
      409,
    );
  }
}
export async function lifecycle(db, user, input, reports) {
  check(user.role === "admin", "관리자 전용입니다.", 403);
  const { id, action, expected } = input;
  const d = db.devices.find((x) => x.id === id);
  check(d && d.team === input.team, "인스턴스를 확인하세요.", 404);
  check(
    d.generation === expected &&
      !d.pendingApproval &&
      !d.editorHash &&
      !d.migration?.active &&
      (!d.upgrade || d.upgrade.result || d.upgrade.expires < Date.now()),
    "설정 변경 또는 진행 중인 작업을 확인하세요.",
    409,
  );
  const r = reports.get(id);
  const ready = r && Date.now() - r.seen < 8000 && r.applied === expected;
  const audit = (event) => log(db, d, event, user.name);
  const requireStopped = () =>
    check(
      d.hostKey &&
        d.driver === "docker" &&
        ready &&
        r.managerCapable &&
        !d.running &&
        r.status === "중지됨",
      "호스팅 Docker를 중지하고 Agent 응답을 기다리세요.",
      409,
    );
  const deploy = (target, v, source) =>
    execute(
      db,
      user,
      "/command",
      {
        id: target.id,
        action: "deploy",
        flows: v.flows,
        healthPath: v.healthPath,
        profile: v.profile,
      },
      reports,
      { source },
    );
  if (action === "autoBackup") {
    check(
      typeof input.enabled === "boolean" && !!d.autoBackup !== input.enabled,
      "자동 백업 상태를 확인하세요.",
      409,
    );
    d.autoBackup = input.enabled;
    audit(
      input.enabled ? "배포 전 구성 백업 활성화" : "배포 전 구성 백업 해제",
    );
    return { ok: true };
  }
  if (action === "lock") {
    check(
      typeof input.locked === "boolean" && !!d.deployLocked !== input.locked,
      "배포 잠금 상태를 새로 확인하세요.",
      409,
    );
    d.deployLocked = input.locked;
    audit(input.locked ? "배포 잠금" : "배포 잠금 해제");
    return { ok: true };
  }
  if (action === "recovery") {
    check(
      ready && r.managerCapable,
      "지원되는 Agent의 응답을 기다리세요.",
      409,
    );
    check(
      Number.isInteger(input.limit) && input.limit >= 0 && input.limit <= 8,
      "재시도 횟수는 0~8입니다.",
    );
    if (input.reserveMiB != null) {
      check(
        r.guardCapable &&
          Number.isInteger(input.reserveMiB) &&
          input.reserveMiB >= 0 &&
          input.reserveMiB <= 1048576 &&
          typeof input.watchdog === "boolean",
        "배포 보호 설정을 확인하세요.",
      );
      check(
        !input.watchdog ||
          (input.limit > 0 &&
            d.versions.at(-1)?.healthPath &&
            r.probePath === d.versions.at(-1).healthPath),
        "활성 HTTP 상태 검사와 1회 이상의 재시도가 필요합니다.",
      );
      d.reserveMiB = input.reserveMiB;
      check(!input.watchdog5xx || (input.watchdog && r.extendedRecovery && input.watchdog5xx===true),"5xx 복구는 무응답 복구와 지원 Agent가 필요합니다.");
      d.watchdog5xx=input.watchdog5xx===true;
      d.watchdog = input.watchdog;
      audit(
        "배포 최소 여유 " +
          input.reserveMiB +
          " MiB · 무응답 복구 " +
          (d.watchdog5xx ? "켜짐 · 5xx 포함" : d.watchdog ? "켜짐" : "꺼짐"),
      );
    }
    d.restartLimit = input.limit;
    d.generation++;
    audit("자동 복구 한도 " + input.limit + "회");
    return { ok: true };
  }
  const current = d.versions[r?.current - 1];
  if (action === "packages") {
    check(
      ready && current && d.running && !r.failure,
      "정상 실행 중인 배포가 필요합니다.",
      409,
    );
    const profile = input.profile;
    if (
      profile &&
      !(r.packageDownload && profile.startsWith("pkg-")) &&
      Array.isArray(r.availableProfiles)
    )
      check(
        r.availableProfiles.includes(profile),
        "해당 장치에 프로필이 없습니다. 먼저 승인 패키지를 반입하세요.",
        409,
      );
    check(
      profile === "" || profiles().some((p) => p.name === profile),
      "승인된 프로필을 선택하세요.",
    );

    return deploy(
      d,
      { ...current, profile },
      "패키지 변경 · " + (profile || "기본"),
    );
  }
  if (action === "backup") {
    check(
      ready && current && !r.failure,
      "최근 적용 버전과 Agent 상태를 확인하세요.",
      409,
    );
    if (input.volume === true) requireStopped();
    const row = {
      kind: "backup",
      id: token(),
      team: d.team,
      sourceId: id,
      name: d.name,
      created: Date.now(),
      actor: user.name,
      version: r.current,
      flows: current.flows,
      profile: current.profile,
      healthPath: current.healthPath,
      env: { ...d.env },
      size: d.size,
      restartLimit: d.restartLimit ?? 3,
      reserveMiB: d.reserveMiB,
      watchdog: d.watchdog,watchdog5xx:d.watchdog5xx,
      stack: d.stack,
      digest:
        d.digest ||
        (d.hostKey && d.driver === "docker" ? r.runtimeImage : undefined),
      volume: input.volume === true,
    };
    if (row.volume) await copyVolume(sourceVolume(d), row.id);
    db.catalog.unshift(row);
    audit("백업 v" + row.version + (row.volume ? " · 데이터 볼륨 포함" : ""));
    return { id: row.id };
  }
  const b = db.catalog.find(
    (x) =>
      x.kind === "backup" &&
      x.sourceId === id &&
      x.team === d.team &&
      x.id === input.backup,
  );
  check(b, "백업을 확인하세요.", 404);
  if (action === "remove-backup") {
    if (b.volume) await docker("volume", "rm", "fp-data-" + b.id);
    db.catalog = db.catalog.filter((x) => x !== b);
    audit("백업 삭제 · " + b.id.slice(0, 8));
    return { ok: true };
  }
  check(["clone", "recover"].includes(action), "작업을 확인하세요.");
  let target = d,
    registration;
  if (action === "clone") {
    registration = execute(
      db,
      user,
      "/register",
      {
        team: d.team,
        app: d.app,
        group: d.group,
        name: input.name,
        runtime: "docker",
        size: b.size || "small",
        port: input.port,
      },
      reports,
    );
    target = db.devices.find((x) => x.id === registration.id);
    target.network = { mode: "isolated", rules: [] };
  } else {
    check(ready && r.managerCapable, "Agent 상태를 확인하세요.", 409);
    if (b.volume) requireStopped();
  }
  if (b.stack)
    check(
      db.catalog.some(
        (x) =>
          x.kind === "stack" &&
          x.id === b.stack &&
          !x.revoked &&
          x.team === d.team,
      ),
      "철회된 스택입니다.",
      409,
    );
  const result = deploy(
    target,
    b,
    (registration ? "복제" : "백업 복원") + " · " + b.name + " v" + b.version,
  );
  if (input.restoreEnv === true) target.env = { ...b.env };
  target.versions.at(-1).env = { ...target.env };
  target.restartLimit = b.restartLimit;
  target.reserveMiB = b.reserveMiB ?? target.reserveMiB;
  target.watchdog5xx = !registration && !!b.watchdog5xx;
  target.watchdog = registration ? false : (b.watchdog ?? target.watchdog);
  if (
    target.driver === "docker" ||
    (!registration && r.runtimeDriver === "docker")
  ) {
    target.size = b.size || target.size;
    target.stack = b.stack;
    target.digest = b.digest;
  }
  if (b.volume) {
    const volumeId = token();
    await copyVolume("fp-data-" + b.id, volumeId);
    target.volumeId = volumeId;
  }
  audit(
    (registration ? "복제 · " + target.name : "백업 복원") +
      " · " +
      b.id.slice(0, 8),
  );
  return { ...result, id: target.id };
}
