import { hash, token, execute } from "./fleet.mjs";
import { seal, open, backupKey } from "./seal.mjs";
import { validate } from "./agent/archive.mjs";
import { permits } from "./identity.mjs";
const check = (ok, msg = "장치 상태 또는 작업을 확인하세요.", code = 409) => {
  if (!ok) throw Object.assign(Error(msg), { code });
};
function log(db, d, event, actor = "시스템") {
  db.audit.unshift({
    team: d.team,
    app: d.app,
    name: d.name,
    event,
    actor,
    time: Date.now(),
  });
}
function ready(d, r) {
  return (
    (d.hostKey || d.identity) &&
    !d.disabled &&
    !d.pendingApproval &&
    !d.editorHash &&
    !d.migration?.active &&
    (!d.upgrade || d.upgrade.result || d.upgrade.expires < Date.now()) &&
    r?.archiveCapable &&
    r.applied === d.generation &&
    !r.failure &&
    !r.stateError &&
    Date.now() - r.seen < 8000
  );
}
export const archives = (db, id) =>
  db.catalog.filter((x) => x.kind === "archive" && x.sourceId === id);
function queue(db, d, r, action, actor, archive) {
  check(
    ready(d, r) && !d.transfer,
    "온라인 Agent 0.12 프로세스 모드와 현재 작업 상태를 확인하세요.",
  );
  if (action === "capture")
    check(
      d.versions[r.current - 1]?.outcome === "success",
      "적용에 성공한 활성 버전이 필요합니다.",
    );
  else check(!d.running && r.status === "중지됨", "런타임을 먼저 중지하세요.");
  const now = Date.now();
  d.transfer = {
    id: token(),
    generation: d.generation,
    mode: action,
    version: r.current,
    runtimeVersion: r.redVersion,
    archive,
    actor,
    expires: now + 120000,
  };
  log(
    db,
    d,
    action === "capture" ? "암호화 백업 요청" : "데이터 복원 요청",
    actor,
  );
}
function finish(db, d, success, message) {
  const job = d.transfer;
  d.lastTransfer = { time: Date.now(), success, message };
  if (job.mode === "capture" && d.backupPolicy)
    d.backupPolicy = {
      ...d.backupPolicy,
      next: Date.now() + (success ? d.backupPolicy.hours * 3600000 : 300000),
    };
  delete d.transfer;
  log(db, d, message, job.actor);
}
export function due(db, now) {
  return db.devices.some((d) =>
    d.transfer
      ? d.transfer.expires <= now
      : !d.disabled && d.backupPolicy?.next <= now,
  );
}
export function tick(db, reports, now) {
  let n = 0;
  for (const d of db.devices) {
    if (d.transfer) {
      if (d.transfer.expires <= now)
        finish(db, d, false, "데이터 전송 시간 초과");
    } else if (!d.disabled && d.backupPolicy?.next <= now) {
      try {
        queue(db, d, reports.get(d.id), "capture", "자동 백업");
      } catch {
        d.backupPolicy = { ...d.backupPolicy, next: now + 300000 };
        d.lastTransfer = {
          success: false,
          time: now,
          message: "백업 대기 · 5분 후 재시도",
        };
      }
      if (++n === 4) break;
    }
  }
}
const label = (b) => "runtime-v1/" + b.team + "/" + b.sourceId + "/" + b.id;
async function read(sql, b) {
  const row = (
    await sql.query("SELECT sealed FROM encrypted_archives WHERE id=$1", [b.id])
  ).rows[0];
  check(row, "백업 파일이 없습니다.");
  try {
    const payload = open(backupKey(), label(b), row.sealed);
    validate(payload.entries);
    return payload;
  } catch {
    check(false, "암호화 백업 무결성 또는 키를 확인하세요.");
  }
}
export async function command(sql, db, user, p, reports) {
  check(user.role === "admin", "관리자 전용입니다.", 403);
  check(!!process.env.FLOW_BACKUP_KEY_FILE, "서버에 백업 키를 설정하세요.");
  backupKey();
  const d = db.devices.find((x) => x.id === p.id && x.team === p.team);
  check(d && d.generation === p.expected && !d.transfer);
  const action = p.action;
  if (action === "restore-new") {
    const source = db.devices.find(
      (x) =>
        x.id === p.sourceId &&
        x.team === d.team &&
        x.app === d.app &&
        x.id !== d.id,
    );
    const b = db.catalog.find(
      (x) =>
        x.kind === "archive" &&
        x.id === p.archive &&
        x.team === d.team &&
        x.sourceId === source?.id,
    );
    check(
      source && b && source.generation === p.sourceGeneration,
      "원본 장치 또는 백업을 확인하세요.",
    );
    const r = reports.get(source.id);
    check(
      !source.running &&
        !source.transfer &&
        !source.disabled && r?.status === "중지됨" &&
        r.applied === source.generation && !r.stateError &&
        Date.now() - r.seen < 8000,
      "먼저 원본 장치를 중지하고 상태를 확인하세요.",
    );
    check(
      !db.devices.some((x) => x.transfer?.origin === source.id),
      "이미 다른 장치로 복원 중입니다.",
    );
    check(
      !d.versions.length &&
        !d.deployLocked &&
        !d.runtimeChange?.pending &&
        !d.monitorOnly &&
        !d.replacedBy,
      "배포 이력이 없는 신규 장치가 필요합니다.",
    );
    const payload = await read(sql, b);
    const target = reports.get(d.id);
    check(
      !payload.runtimeVersion || target?.redVersion === payload.runtimeVersion,
      "백업과 대상의 Node-RED 버전이 다릅니다.",
    );
    check(
      !payload.profile || target?.availableProfiles?.includes(payload.profile),
      "대상에 같은 패키지 프로필을 먼저 준비하세요.",
    );
    queue(db, d, target, "restore", user.name, b.id);
    d.transfer.origin = source.id;
    b.verified = Date.now();
    log(db, d, "신규 장치 복원 · " + source.name + " v" + b.version, user.name);
    return {};
  }
  if (action === "schedule") {
    check(
      !d.disabled &&
        [0, 1, 6, 12, 24, 168].includes(p.hours) &&
        Number.isInteger(p.keep) &&
        p.keep >= 1 &&
        p.keep <= 90,
      "주기와 보관 개수를 확인하세요.",
      400,
    );
    if (p.hours)
      check(ready(d, reports.get(d.id)), "백업 지원 Agent를 연결하세요.");
    d.backupPolicy = p.hours
      ? { hours: p.hours, keep: p.keep, next: Date.now() }
      : null;
    log(
      db,
      d,
      p.hours
        ? "정기 백업 설정 · " + p.hours + "시간 / " + p.keep + "개"
        : "정기 백업 해제",
      user.name,
    );
  } else if (action === "capture")
    queue(db, d, reports.get(d.id), action, user.name);
  else {
    const b = db.catalog.find(
      (b) => b.kind === "archive" && b.id === p.archive && b.team === d.team,
    );
    check(
      b &&
        (b.sourceId === d.id ||
          db.devices.some(
            (old) =>
              old.id === b.sourceId &&
              old.replacedBy === d.id &&
              old.team === d.team,
          )),
      "이 장치에 연결된 백업을 선택하세요.",
    );
    if (action === "delete") {
      check(
        !db.devices.some((x) => x.transfer?.archive === b.id),
        "복원 중인 백업입니다.",
      );
      db.catalog = db.catalog.filter((x) => x !== b);
      log(db, d, "암호화 백업 삭제", user.name);
      return { remove: [b.id] };
    }
    await read(sql, b);
    if (action === "verify") {
      b.verified = Date.now();
      log(db, d, "암호화 백업 검증 성공", user.name);
    } else {
      check(action === "restore");
      check(!d.deployLocked, "배포 잠금을 해제하세요.");
      queue(db, d, reports.get(d.id), action, user.name, b.id);
    }
  }
  return {};
}
export async function receive(sql, db, auth, socket, p) {
  const d = db.devices.find((d) => d.key === hash(auth));
  check(
    d && permits(d, socket) && (d.identity || (d.hostKey && !socket.encrypted)),
    "인증 실패",
    401,
  );
  const job = d.transfer;
  check(
    job &&
      job.id === p.job &&
      job.expires > Date.now() &&
      job.generation === d.generation,
  );
  if (p.phase === "failed") {
    finish(
      db,
      d,
      false,
      "Agent 파일 처리 실패 · 경로, 권한과 용량을 확인하세요.",
    );
    return {};
  }
  if (job.mode === "capture") {
    check(p.phase === "upload");
    const bytes = validate(p.entries);
    const v = d.versions[job.version - 1];
    const b = {
      kind: "archive",
      team: d.team,
      sourceId: d.id,
      name: d.name,
      id: token(),
      version: job.version,
      created: Date.now(),
      bytes,
      count: p.entries.length,
      actor: job.actor,
    };
    const sealed = seal(backupKey(), label(b), {
      entries: p.entries,
      runtimeVersion: job.runtimeVersion,
      recovery: {
        reserveMiB: d.reserveMiB,
        watchdog: d.watchdog,
        watchdog5xx: d.watchdog5xx,
      },
      flows: v.flows,
      profile: v.profile,
      healthPath: v.healthPath,
      env: d.env,
      restartLimit: d.restartLimit ?? 3,
    });
    b.stored = sealed.length;
    const verified = open(backupKey(), label(b), sealed);
    check(
      validate(verified.entries) === bytes &&
        verified.entries.length === b.count,
      "백업 검증 실패",
    );
    b.verified = Date.now();
    db.catalog.unshift(b);
    const remove = d.backupPolicy
      ? archives(db, d.id)
          .slice(d.backupPolicy.keep)
          .filter((x) => !db.devices.some((t) => t.transfer?.archive === x.id))
          .map((x) => x.id)
      : [];
    db.catalog = db.catalog.filter((x) => !remove.includes(x.id));
    finish(db, d, true, "암호화 백업 완료 · " + b.count + "개 파일");
    return { insert: { id: b.id, sealed, created: b.created }, remove };
  }
  check(!d.running);
  const b = db.catalog.find(
    (x) => x.kind === "archive" && x.id === job.archive,
  );
  const payload = await read(sql, b);
  if (p.phase === "download") return { entries: payload.entries };
  check(p.phase === "installed");
  d.env = payload.env;
  d.restartLimit = payload.restartLimit;
  if (payload.recovery) {
    d.reserveMiB = payload.recovery.reserveMiB;
    d.watchdog = payload.recovery.watchdog;
    d.watchdog5xx = payload.recovery.watchdog5xx;
  }
  execute(
    db,
    { name: job.actor, role: "admin" },
    "/command",
    {
      id: d.id,
      action: "deploy",
      flows: payload.flows,
      profile: payload.profile,
      healthPath: payload.healthPath,
    },
    new Map(),
    { source: "암호화 백업 v" + b.version },
  );
  finish(db, d, true, "파일 복원 완료 · 런타임 재배포 요청");
  return {};
}
export async function persistArchive(sql, change) {
  const b = change.insert;
  if (b)
    await sql.query("INSERT INTO encrypted_archives VALUES($1,$2,$3)", [
      b.id,
      b.sealed,
      b.created,
    ]);
  if (change.remove?.length)
    await sql.query("DELETE FROM encrypted_archives WHERE id=ANY($1::text[])", [
      change.remove,
    ]);
}
