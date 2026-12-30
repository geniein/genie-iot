import { token, hash, execute } from "./fleet.mjs";
import { enrollmentHost, issue, permits } from "./identity.mjs";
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
    event,
  });
}
function available(d) {
  return (
    !d.pendingApproval &&
    !d.disabled &&
    !d.editorHash &&
    !d.migration?.active &&
    (!d.upgrade || d.upgrade.result || d.upgrade.expires <= Date.now())
  );
}
export function claim(db, auth, input, socket) {
  check(
    process.env.FLOW_PKI_DIR && /^[a-f0-9]{48}$/.test(auth),
    "등록 정보를 확인하세요.",
    401,
  );
  if (input.renew === true) {
    const d = db.devices.find((d) => d.key === hash(auth));
    check(d?.identity && permits(d, socket), "장치 인증이 필요합니다.", 401);
    const { identity, cert } = issue(d.id, input.publicKey);
    d.identity = identity;
    audit(db, d, "Agent", "장치 인증서 갱신");
    return { cert, id: d.id };
  }
  const row = db.catalog.find(
    (x) => x.kind === "enrollment" && x.codeHash === hash(auth),
  );
  check(
    row && !row.used && !row.revoked && row.expires > Date.now(),
    "유효한 일회성 등록 코드가 필요합니다.",
    401,
  );
  const { team, app, group, name } = row;
  const admin = { role: "admin", name: row.actor };
  const { id, secret } = execute(
    db,
    admin,
    "/register",
    { name, team, app, group, pendingApproval: true },
    new Map(),
  );
  const d = db.devices.find((x) => x.id === id);
  if (row.initialRuntime === "agent") d.running = false;
  const { identity, cert } = issue(id, input.publicKey);
  d.identity = identity;
  row.used = Date.now();
  row.device = id;
  delete row.codeHash;
  audit(db, d, "Agent", "일회성 등록 · 승인 대기");
  return { id, secret, cert };
}
export function provision(db, user, p, reports) {
  const { action, team, id, expected, app, group } = p;
  check(
    user.role === "admin" && db.teams.includes(team),
    "관리자 권한을 확인하세요.",
    403,
  );
  if (action === "invite") {
    check(process.env.FLOW_PKI_DIR, "서버 장치 인증기관을 설정하세요.");
    check(
      [p.name, app, group].every(
        (x) => typeof x === "string" && x.trim() && x.length <= 64,
      ),
      "장치명, 앱, 그룹을 입력하세요.",
      400,
    );
    const code = token();
    const row = {
      kind: "enrollment",
      initialRuntime: p.initialRuntime === "agent" ? "agent" : "node-red",
      id: token(),
      name: p.name.trim(),
      team,
      app: app.trim(),
      group: group.trim(),
      actor: user.name,
      codeHash: hash(code),
      expires: Date.now() + 900000,
    };
    db.catalog.unshift(row);
    audit(db, row, user.name, "등록 코드 발급");
    return { code, id: row.id, host: enrollmentHost(), expires: row.expires };
  }
  if (action === "cancel") {
    const row = db.catalog.find(
      (x) => x.id === id && x.team === team && x.kind === "enrollment",
    );
    check(row && !row.used && !row.revoked, "등록 코드 상태가 변경됐습니다.");
    row.revoked = Date.now();
    delete row.codeHash;
    audit(db, row, user.name, "등록 코드 취소");
    return { ok: true };
  }
  if (action === "environment") {
    const targets = db.devices.filter(
      (d) =>
        !d.disabled &&
        !d.pendingApproval &&
        d.team === team &&
        d.app === app &&
        d.group === group,
    );
    check(
      targets.length &&
        targets.length === Object.keys(expected || {}).length &&
        targets.every((d) => available(d) && expected[d.id] === d.generation),
      "그룹 또는 장치 상태가 변경됐습니다.",
    );
    const patch = p.patch;
    check(
      patch &&
        typeof patch === "object" &&
        !Array.isArray(patch) &&
        Object.keys(patch).length &&
        Object.entries(patch).every(
          ([k, v]) =>
            /^FLOW_[A-Z0-9_]{1,96}$/.test(k) &&
            (v === null || (typeof v === "string" && v.length <= 2048)),
        ),
      "FLOW_ 키와 문자열 또는 null을 입력하세요.",
      400,
    );
    for (const d of targets) {
      const env = { ...d.env };
      for (const [k, v] of Object.entries(patch))
        if (v === null) delete env[k];
        else env[k] = v;
      check(
        Buffer.byteLength(JSON.stringify(env)) <= 65536,
        "환경변수 용량을 확인하세요.",
        400,
      );
      execute(
        db,
        user,
        "/settings",
        { id: d.id, name: d.name, app, group, env, expected: d.generation },
        reports,
      );
    }
    audit(
      db,
      { team, app, name: group },
      user.name,
      "환경변수 일괄 변경 · " + targets.length + "대",
    );
    return { count: targets.length };
  }
  const d = db.devices.find((x) => x.team === team && x.id === id);
  check(
    d && !d.hostKey && !d.disabled && d.generation === expected,
    "원격 장치 상태를 확인하세요.",
  );
  if (action === "revoke") {
    check(
      d.identity && d.identity.fingerprint === p.fingerprint,
      "인증서가 변경됐습니다.",
    );
    d.disabled = true;
    d.key = hash(token());
    d.identity = { ...d.identity, revoked: Date.now() };
    d.editorHash = null;
    d.generation++;
    audit(db, d, user.name, "장치 인증서 폐기");
    return { ok: true };
  }
  check(
    action === "replace" &&
      available(d) &&
      d.identity &&
      !d.versions.length &&
      reports.get(id)?.seen > Date.now() - 8000,
    "승인을 마친 온라인 신규 장치가 필요합니다.",
  );
  const b = db.catalog.find(
    (x) => x.kind === "backup" && x.team === team && x.id === p.backup,
  );
  const old = db.devices.find(
    (x) =>
      x.id === b?.sourceId &&
      x.team === team &&
      x.group === d.group &&
      x.app === d.app,
  );
  check(
    old &&
      !old.hostKey &&
      old.id !== id &&
      !b.volume &&
      !old.replacedBy &&
      old.generation === p.previous &&
      !old.editorHash &&
      !old.pendingApproval &&
      !(reports.get(old.id)?.seen > Date.now() - 15000),
    "원본의 연결을 종료하고 동일 그룹의 원격 백업을 선택하세요.",
  );
  check(
    !db.jobs.some(
      (j) =>
        j.status === "pending" && Object.hasOwn(j.request.expected, old.id),
    ),
    "기존 장치 예약을 해제하세요.",
  );
  d.env = { ...b.env };
  d.restartLimit = b.restartLimit;
  const result = execute(
    db,
    user,
    "/command",
    {
      id,
      action: "deploy",
      flows: b.flows,
      profile: b.profile,
      healthPath: b.healthPath,
    },
    reports,
    { source: "교체 복원 · " + old.name, snapshot: b.id },
  );
  old.key = hash(token());
  old.disabled = true;
  old.replacedBy = d.id;
  old.running = false;
  old.generation++;
  if (old.identity) old.identity = { ...old.identity, revoked: Date.now() };
  audit(db, d, user.name, "교체 복원 · " + old.name + " v" + b.version);
  return { ...result, id, previousId: old.id };
}
