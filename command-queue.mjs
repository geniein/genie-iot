import { execute, hash, token } from "./fleet.mjs";
import { verdict } from "./rollout.mjs";
const active = (x) => ["issued", "delayed"].includes(x.status);
const waiting = (x) => ["waiting", "backoff"].includes(x.status);
const pending = (x) => active(x) || waiting(x);
function check(ok, message, code = 409) {
  if (!ok) throw Object.assign(Error(message), { code });
}
function audit(db, d, actor, event) {
  db.audit.unshift({
    team: d.team,
    app: d.app,
    name: d.name,
    time: Date.now(),
    actor,
    event: "명령 큐 · " + event,
  });
}
const finish = (row, status, now) => ({ ...row, status, finished: now });
function push(d, row) {
  const entries = [row, ...(d.commands || [])];
  let completed = 0;
  d.commands = entries.filter((x) => pending(x) || ++completed <= 40);
}
// Immediate desired-state commands supersede all earlier outstanding work.
export function issued(d, action, batch, actor, orderedId) {
  const now = Date.now();
  const fields = {
    status: "issued",
    batch,
    generation: d.generation,
    version: d.versions.length,
    issued: now,
  };
  if (orderedId) {
    d.commands = d.commands.map((x) =>
      x.id === orderedId
        ? { ...x, ...fields, attempts: x.attempts + 1 }
        : waiting(x)
          ? { ...x, base: d.generation }
          : x,
    );
  } else {
    d.commands = (d.commands || []).map((x) =>
      pending(x) ? finish(x, "superseded", now) : x,
    );
    push(d, {
      id: token(),
      actor,
      created: now,
      action,
      attempts: 1,
      ...fields,
    });
  }
}
export function summary(entries) {
  if (!entries?.length) return;
  return {
    depth: entries.filter(pending).length,
    head:
      entries.find(active)?.status ||
      entries.findLast(waiting)?.status ||
      entries[0].status,
  };
}
function outcome(d, x, r, now) {
  if (d.disabled || d.generation !== x.generation) return "superseded";
  if (r?.seen >= x.issued && r.applied === x.generation) {
    if (r.failure || r.status === "배포 실패" || r.status === "복원 실패")
      return r.recovered && r.current !== x.version ? "rollback" : "failed";
    if (!r.stateError) {
      if (x.action === "stop" && r.status === "중지됨") return "success";
      if (
        x.action !== "stop" &&
        r.current === x.version &&
        r.status === "실행 중"
      ) {
        const v = d.versions[x.version - 1];
        if (!v?.healthPath || r.healthPassed === v.healthPath) return "success";
      }
    }
  }
  if (x.action === "deploy") {
    const v = d.versions[x.version - 1];
    const result =
      v?.outcome === "pending" ? verdict(d, r, x.version) : v?.outcome;
    if (["failed", "rollback", "superseded", "success"].includes(result))
      return result;
  }
  if (x.status === "issued" && now - x.issued >= 120000) return "delayed";
}
function free(d, now) {
  return (
    !d.disabled &&
    !d.pendingApproval &&
    !d.editorHash &&
    !d.transfer &&
    !d.migration?.active &&
    (!d.upgrade || d.upgrade.result || d.upgrade.expires <= now)
  );
}
function connected(d, r, now) {
  return (
    r && now - r.seen < 8000 && r.applied === d.generation && !r.stateError
  );
}
export function needsWork(d, r, now) {
  if (!d.commands?.length) return false;
  const first = d.commands.find(active);
  if (first && outcome(d, first, r, now)) return true;
  const next = d.commands.findLast(waiting);
  return (
    !!next &&
    (next.base !== d.generation ||
      d.disabled ||
      d.commands.some((x) => waiting(x) && x.expires <= now) ||
      (!first && free(d, now) && connected(d, r, now) && now >= next.due))
  );
}
export function observe(db, d, r, now) {
  if (!d.commands?.length) return;
  const row = d.commands.find(active);
  const status = row && outcome(d, row, r, now);
  const next = d.commands.findLast(waiting);
  const stale = next && (d.disabled || next.base !== d.generation);
  if (!status && !stale) return;
  const retry =
    row?.ordered &&
    ["failed", "rollback"].includes(status) &&
    row.attempts <= row.retries &&
    row.expires > now;
  const block =
    stale || (!retry && ["failed", "rollback", "superseded"].includes(status));
  d.commands = d.commands.map((x) => {
    if (x === row && status) {
      if (retry)
        return {
          ...x,
          status: "backoff",
          base: x.generation,
          due: now + 5000 * 2 ** (x.attempts - 1),
        };
      return status === "delayed" ? { ...x, status } : finish(x, status, now);
    }
    return block && waiting(x)
      ? finish(x, stale ? "superseded" : "blocked", now)
      : x;
  });
  if (status && row.ordered)
    audit(
      db,
      d,
      "Agent",
      row.action + " · " + (retry ? "재시도 대기" : status),
    );
}
export function advanceQueue(db, reports, now = Date.now()) {
  let count = 0;
  for (const d of db.devices) {
    const report = reports.get(d.id);
    if (!needsWork(d, report, now)) continue;
    observe(db, d, report, now);
    const expired = d.commands.findLastIndex(
      (x) => waiting(x) && x.expires <= now,
    );
    if (expired >= 0) {
      d.commands = d.commands.map((x, i) =>
        i <= expired && waiting(x)
          ? finish(x, i === expired ? "expired" : "blocked", now)
          : x,
      );
      audit(db, d, "시스템", "대기 만료 · 후속 명령 차단");
    }
    const row = d.commands.findLast(waiting);
    if (!row) continue;
    if (
      d.commands.some(active) ||
      !connected(d, report, now) ||
      !free(d, now) ||
      row.due > now
    )
      continue;
    const snapshot = db.library.find(
      (s) => s.id === row.snapshot && s.team === d.team,
    );
    if (row.action === "deploy" && !snapshot) {
      d.commands = d.commands.map((x) =>
        waiting(x) ? finish(x, "blocked", now) : x,
      );
      audit(db, d, "시스템", "스냅샷 접근 불가");
      continue;
    }
    execute(
      db,
      { name: row.actor, role: "admin" },
      "/command",
      {
        id: d.id,
        action: row.action,
        flows: snapshot?.flows,
        healthPath: snapshot?.healthPath,
        profile: snapshot?.profile,
      },
      reports,
      snapshot ? { snapshot: snapshot.id, source: snapshot.name } : {},
      row.id,
    );
    if (++count === 50) break;
  }
}
export function control(db, user, input) {
  check(user.role === "admin", "관리자 권한이 필요합니다.", 403);
  const d = db.devices.find((x) => x.id === input.id && x.team === input.team);
  check(d, "장치를 찾을 수 없습니다.", 404);
  const entries = d.commands || [],
    now = Date.now();
  if (input.action === "list") return { entries };
  if (input.action === "cancel") {
    const row = entries.find((x) => x.id === input.commandId);
    check(row && waiting(row), "이미 발행됐거나 종료된 명령입니다.");
    const i = entries.indexOf(row);
    d.commands = entries.map((x, n) =>
      n <= i && waiting(x)
        ? finish(x, x === row ? "cancelled" : "blocked", now)
        : x,
    );
    audit(db, d, user.name, "대기 취소 · 후속 명령 차단");
    return { id: row.id };
  }
  check(
    d.generation === input.expected && free(d, now),
    "장치 상태 또는 세대가 변경됐습니다.",
  );
  const { ttl = 3600, retries = 0 } = input;
  check(
    Number.isInteger(ttl) &&
      ttl >= 30 &&
      ttl <= 86400 &&
      Number.isInteger(retries) &&
      retries >= 0 &&
      retries <= 3,
    "대기 시간 또는 재시도 횟수를 확인하세요.",
    400,
  );
  let steps = input.steps;
  if (input.action === "retry") {
    const x = entries.find((x) => x.id === input.commandId);
    check(
      x?.ordered &&
        ["failed", "rollback", "expired", "blocked"].includes(x.status) &&
        !entries.some(pending) &&
        (x.generation ?? x.base) === d.generation,
      "최신 실패 기록만 다시 요청할 수 있습니다.",
    );
    steps = [x];
  } else check(input.action === "enqueue", "요청을 확인하세요.", 400);
  check(
    Array.isArray(steps) &&
      steps.length > 0 &&
      steps.length + entries.filter(pending).length <= 20,
    "장치별 대기 한도는 20건입니다.",
    400,
  );
  const group = token();
  for (const step of steps) {
    check(
      ["stop", "start", "restart", "deploy"].includes(step?.action),
      "명령을 확인하세요.",
      400,
    );
    const snapshot =
      step.action === "deploy"
        ? db.library.find((x) => x.team === d.team && x.id === step.snapshot)
        : null;
    check(step.action !== "deploy" || snapshot, "스냅샷을 확인하세요.", 400);
    push(d, {
      id: token(),
      group,
      ordered: true,
      base: d.generation,
      status: "waiting",
      actor: user.name,
      created: now,
      action: step.action,
      snapshot: snapshot?.id,
      name: snapshot?.name,
      due: now,
      expires: now + ttl * 1000,
      retries,
      attempts: 0,
    });
  }
  audit(db, d, user.name, "순차 등록 · " + steps.length + "건");
  return { group, count: steps.length };
}
export async function receipt(sql, user, route, p) {
  if (p.requestId === undefined) return;
  check(
    typeof p.requestId === "string" &&
      /^[a-zA-Z0-9_-]{16,96}$/.test(p.requestId),
    "requestId 형식 오류",
    400,
  );
  const owner = user.id || "admin",
    digest = hash(
      JSON.stringify([route, p], (_, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((k) => [k, v[k]]),
            )
          : v,
      ),
    );
  const {
    rows: [prev],
  } = await sql.query(
    "SELECT digest,result FROM command_receipts WHERE owner_id=$1 AND request_id=$2 AND expires>$3",
    [owner, p.requestId, Date.now()],
  );
  check(!prev || prev.digest === digest, "동일한 요청 ID의 내용이 다릅니다.");
  return {
    cached: prev?.result,
    save: async (result) =>
      sql.query(
        "INSERT INTO command_receipts VALUES($1,$2,$3,$4,$5) ON CONFLICT(owner_id,request_id) DO UPDATE SET result=$4,digest=$3,expires=$5",
        [owner, p.requestId, digest, result, Date.now() + 86400000],
      ),
  };
}
