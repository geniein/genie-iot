import { execute, token } from "./fleet.mjs";
import { live } from "./rollout.mjs";
function check(ok, message, code = 409) {
  if (!ok) throw Object.assign(Error(message), { code });
}
export const activeWave = (w) =>
  ["running", "restoring", "stopping"].includes(w.status);
function audit(db, w, event) {
  db.audit.unshift({
    team: w.team,
    app: w.app,
    name: w.name,
    actor: w.rollbackActor || w.actor,
    time: Date.now(),
    event: "순차 배포 · " + w.group + " · " + event,
  });
}
function safe(d, w, t) {
  return (
    d &&
    d.team === w.team &&
    d.app === w.app &&
    d.group === w.group &&
    d.generation === t.generation &&
    !d.disabled &&
    !d.pendingApproval &&
    !d.editorHash &&
    !d.migration?.active &&
    (!d.upgrade || d.upgrade.result || d.upgrade.expires <= Date.now())
  );
}
function deploy(db, w, t, d, v, reports, batch) {
  execute(
    db,
    { role: "admin", name: w.rollbackActor || w.actor },
    "/command",
    {
      id: d.id,
      action: "deploy",
      flows: v.flows,
      profile: v.profile,
      healthPath: v.healthPath,
    },
    reports,
    { batch, wave: w.id, source: w.name },
  );
  t.generation = d.generation;
  return d.versions.length;
}
export function waveCommand(db, user, input, reports) {
  check(user.role === "admin", "관리자 권한이 필요합니다.", 403);
  const { action, team, app, group, snapshot, size, threshold, expected } =
    input;
  if (action === "create") {
    const snap = db.library.find((s) => s.id === snapshot && s.team === team);
    const ds = db.devices.filter(
      (d) =>
        !d.disabled &&
        !d.pendingApproval &&
        d.team === team &&
        d.app === app &&
        d.group === group,
    );
    check(
      snap &&
        ds.length &&
        Number.isInteger(size) &&
        size >= 1 &&
        size <= 100 &&
        Number.isInteger(threshold) &&
        threshold >= 1 &&
        threshold <= 100,
      "스냅샷과 배포 조건을 확인하세요.",
      400,
    );
    check(
      Object.keys(expected || {}).length === ds.length &&
        !db.waves.some(
          (w) =>
            activeWave(w) &&
            w.team === team &&
            w.app === app &&
            w.group === group,
        ),
      "그룹 구성이 변경되었거나 배포 중입니다.",
    );
    const w = {
      id: token(),
      team,
      app,
      group,
      snapshot,
      size,
      threshold,
      name: snap.name,
      actor: user.name,
      created: Date.now(),
      status: "running",
    };
    w.targets = ds.map((d) => {
      const r = reports.get(d.id),
        t = {
          id: d.id,
          name: d.name,
          generation: expected[d.id],
          before: r?.current,
        };
      check(
        safe(d, w, t) && d.running && live(d, r, t.before, t.generation),
        d.name + "의 실행 상태와 이전 배포 버전을 확인하세요.",
      );
      return t;
    });
    db.waves.unshift(w);
    audit(db, w, "시작 · " + ds.length + "대");
    advanceWave(db, w, reports);
    return { id: w.id };
  }
  const w = db.waves.find((x) => x.id === input.id && x.team === team);
  check(w && input.status === w.status, "배포 상태를 다시 확인하세요.");
  if (action === "stop" && w.status === "running") {
    w.status = "stopping";
    audit(db, { ...w, actor: user.name }, "추가 배포 중단");
  } else {
    check(
      action === "rollback" &&
        ["stopped", "done", "partial", "blocked"].includes(w.status),
      "진행 중인 명령의 결과를 기다리세요.",
    );
    check(
      !db.waves.some(
        (other) =>
          activeWave(other) &&
          other.team === w.team &&
          other.app === w.app &&
          other.group === w.group,
      ),
      "같은 그룹의 작업이 진행 중입니다.",
    );
    const selected = w.targets.filter((t) => t.version && !t.restored);
    check(selected.length, "복원 대상이 없습니다.");
    const batch = token();
    for (const t of selected) {
      const d = db.devices.find((x) => x.id === t.id);
      check(
        safe(d, w, t) && d.versions[t.version - 1]?.wave === w.id,
        t.name + "에 후속 변경이 있어 일괄 복원을 취소했습니다.",
      );
    }
    w.rollbackActor = user.name;
    for (const t of selected) {
      const d = db.devices.find((x) => x.id === t.id);
      t.restore = deploy(db, w, t, d, d.versions[t.before - 1], reports, batch);
      delete t.restoreResult;
    }
    w.status = "restoring";
    audit(db, w, "일괄 롤백 · " + selected.length + "대");
  }
  return { id: w.id };
}
export function advanceWave(db, w, reports) {
  const restoring = w.status === "restoring",
    key = restoring ? "restore" : "version",
    result = restoring ? "restoreResult" : "result";
  const byId = new Map(db.devices.map((d) => [d.id, d]));
  let changed = false,
    waiting = false;
  for (const t of w.targets) {
    if (!t[key] || t[result]) continue;
    const d = byId.get(t.id),
      v = d?.versions[t[key] - 1];
    let outcome =
      !v || d.generation !== t.generation ? "superseded" : v.outcome;
    if (outcome === "pending") {
      if (Date.now() - v.time < 120000) {
        waiting = true;
        continue;
      }
      outcome = "timeout";
    }
    t[result] = outcome;
    if (restoring) t.restored = outcome === "success";
    changed = true;
  }
  if (waiting) return changed;
  const finish = (status, message) => {
    w.status = status;
    delete w.waitSince;
    w.message = message;
    w.finished = Date.now();
    audit(db, w, message);
    return true;
  };
  if (restoring)
    return w.targets.some((t) => t.restore && !t.restored)
      ? finish("restoreFailed", "일괄 롤백 실패 장치 확인 필요")
      : finish("restored", "일괄 롤백 완료");
  const sent = w.targets.filter((t) => t.version),
    bad = sent.filter((t) => t.result !== "success");
  if (w.status === "stopping") return finish("stopped", "관리자가 중단함");
  if (bad.some((t) => ["timeout", "superseded"].includes(t.result)))
    return finish("blocked", "시간 초과 또는 후속 변경으로 중단");
  if (sent.length && bad.length * 100 >= sent.length * w.threshold)
    return finish("blocked", "누적 실패율 임계값 도달");
  if (sent.length === w.targets.length)
    return bad.length
      ? finish("partial", "일부 실패로 종료")
      : finish("done", "배포 완료");
  const next = w.targets.slice(
    sent.length,
    sent.length + (sent.length ? w.size : 1),
  );
  const snap = db.library.find((s) => s.id === w.snapshot && s.team === w.team);
  if (!snap || next.some((t) => !safe(byId.get(t.id), w, t)))
    return finish("blocked", "대상 설정 또는 그룹 변경으로 중단");
  if (
    next.some(
      (t) => !live(byId.get(t.id), reports.get(t.id), t.before, t.generation),
    )
  ) {
    if (!w.waitSince) {
      w.waitSince = Date.now();
      return true;
    }
    if (Date.now() - w.waitSince >= 120000)
      return finish("blocked", "장치 연결 대기 시간 초과");
    return changed;
  }
  delete w.waitSince;
  const batch = token();
  for (const t of next)
    t.version = deploy(db, w, t, byId.get(t.id), snap, reports, batch);
  return true;
}
