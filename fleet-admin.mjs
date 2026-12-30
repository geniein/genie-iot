import { token } from "./fleet.mjs";
import { provision } from "./provision.mjs";
import { lifecycle } from "./lifecycle.mjs";
import { check, log } from "./operations.mjs";
const nameOK = (v) =>
  typeof v === "string" && v.trim() && v.length <= 64 && !/[\x00-\x1f]/.test(v);
const active = (x, now) =>
  x.kind === "enrollment" && !x.used && !x.revoked && x.expires > now;
export async function fleetAdmin(db, user, p, reports) {
  const { team, action } = p;
  check(
    user.role === "admin" && db.teams.includes(team),
    "관리자 전용입니다.",
    403,
  );
  const now = Date.now();
  if (action === "invites") {
    check(
      [p.app, p.group].every(nameOK) &&
        Array.isArray(p.names) &&
        p.names.length > 0 &&
        p.names.length <= 100 &&
        p.names.every(nameOK),
      "앱, 그룹과 장치명 1~100개를 확인하세요.",
      400,
    );
    const names = p.names.map((n) => n.trim());
    const occupied = new Set(
      [...db.devices, ...db.catalog.filter((x) => active(x, now))]
        .filter((d) => d.team === team && d.app === p.app.trim())
        .map((d) => d.name),
    );
    check(
      new Set(names).size === names.length &&
        !names.some((n) => occupied.has(n)),
      "중복된 이름이나 발급된 코드가 있습니다.",
    );
    return {
      tickets: names.map((name) => ({
        name,
        ...provision(
          db,
          user,
          { action: "invite", team, name, app: p.app, group: p.group },
          reports,
        ),
      })),
    };
  }
  if (action === "save") {
    const { limit, reserveMiB, watchdog, watchdog5xx } = p;
    check(
      nameOK(p.name) &&
        Number.isInteger(limit) &&
        limit >= 0 &&
        limit <= 8 &&
        Number.isInteger(reserveMiB) &&
        reserveMiB >= 0 &&
        reserveMiB <= 1048576 &&
        typeof watchdog === "boolean" &&
        typeof watchdog5xx === "boolean" &&
        (!watchdog || limit > 0) &&
        (!watchdog5xx || watchdog),
      "복구 정책 값을 확인하세요.",
      400,
    );
    check(
      !db.catalog.some(
        (x) =>
          x.team === team &&
          x.kind === "recovery-template" &&
          x.name === p.name.trim(),
      ),
      "같은 이름의 정책이 있습니다.",
    );
    const row = {
      kind: "recovery-template",
      team,
      name: p.name.trim(),
      id: token(),
      limit,
      reserveMiB,
      watchdog,
      watchdog5xx,
    };
    db.catalog.unshift(row);
    log(db, row, "복구 정책 저장", user.name);
    return { id: row.id };
  }
  if (action === "renew") {
    const d = db.devices.find((x) => x.id === p.id && x.team === team),
      r = reports.get(p.id);
    check(
      d?.identity &&
        !d.disabled &&
        !d.pendingApproval &&
        d.identity.expires > now &&
        !d.identity.pending &&
        !d.identity.requested &&
        d.identity.fingerprint === p.fingerprint &&
        r?.autoRenew &&
        now - r.seen < 8000,
      "연결, 갱신 지원 여부와 인증서 상태를 확인하세요.",
    );
    d.identity = { ...d.identity, requested: now };
    log(db, d, "장치 인증서 조기 갱신 요청", user.name);
    return { ok: true };
  }
  const row = db.catalog.find(
    (x) => x.kind === "recovery-template" && x.team === team && x.id === p.id,
  );
  check(row, "복구 정책을 확인하세요.");
  if (action === "delete") {
    db.catalog = db.catalog.filter((x) => x !== row);
    log(db, row, "복구 정책 삭제", user.name);
    return { ok: true };
  }
  check(
    action === "apply" && nameOK(p.app) && nameOK(p.group),
    "그룹을 확인하세요.",
    400,
  );
  const targets = db.devices.filter(
    (d) =>
      d.team === team &&
      d.app === p.app &&
      d.group === p.group &&
      !d.monitorOnly &&
      !d.disabled &&
      !d.pendingApproval,
  );
  check(
    targets.length > 0 &&
      targets.length <= 100 &&
      targets.length === Object.keys(p.expected || {}).length &&
      targets.every(
        (d) =>
          p.expected[d.id] === d.generation &&
          !d.transfer &&
          !d.deployLocked &&
          !d.runtimeChange?.pending &&
          !reports.get(d.id)?.failure &&
          !reports.get(d.id)?.stateError,
      ),
    "대상 변경, 배포 잠금 또는 장애가 있습니다. 그룹은 최대 100대입니다.",
  );
  for (const d of targets)
    await lifecycle(
      db,
      user,
      { ...row, id: d.id, expected: d.generation, action: "recovery" },
      reports,
    );
  log(
    db,
    { ...row, app: p.app },
    "복구 정책 적용 · " + p.group + " · " + targets.length + "대",
    user.name,
  );
  return { count: targets.length };
}
