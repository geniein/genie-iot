const reasons = {
  success: "적용 성공",
  failed: "적용 실패",
  rollback: "자동 복원",
  superseded: "후속 명령으로 대체",
};
export function checkPath(path, flows) {
  if (path === "") return;
  if (
    typeof path !== "string" ||
    !/^\/[A-Za-z0-9_./-]{0,159}$/.test(path) ||
    path.includes("//") ||
    path.includes("..") ||
    /^\/editor(?:\/|$)/.test(path) ||
    !flows.some(
      (n) => n.type === "http in" && n.method === "get" && n.url === path,
    )
  ) {
    throw Object.assign(
      Error("상태 확인 경로는 플로우에 존재하는 고정 GET 경로여야 합니다."),
      { code: 400 },
    );
  }
}
export function live(d, r, version, generation) {
  const v = d?.versions[version - 1];
  return (
    !!v &&
    d.generation === generation &&
    r?.applied === generation &&
    r.current === version &&
    r.status === "실행 중" &&
    !r.failure &&
    !r.stateError &&
    Date.now() - r.seen < 8000 &&
    (!v.healthPath || r.healthPassed === v.healthPath)
  );
}
export function verdict(d, r, version) {
  const v = d.versions[version - 1];
  if (v?.outcome !== "pending") return;
  if (d.generation !== v.generation) return "superseded";
  if (!r || r.seen < v.time) return;
  if (r.incompatible) return "failed";
  if (r.applied !== v.generation) return;
  if (r.failure || r.status === "복원 실패" || r.status === "배포 실패")
    return r.recovered && r.current !== version && r.status === "실행 중"
      ? "rollback"
      : "failed";
  if (live(d, r, version, v.generation)) return "success";
}
// Acknowledgements are tied to one immutable version and one command generation.
export function reconcile(db, reports) {
  for (const d of db.devices) {
    const r = reports.get(d.id);
    for (
      let number = Math.max(1, d.versions.length - 1);
      number <= d.versions.length;
      number++
    ) {
      const outcome = verdict(d, r, number);
      if (!outcome) continue;
      const v = d.versions[number - 1],
        finished = Date.now();
      d.versions[number - 1] = {
        ...v,
        outcome,
        finished,
        reason: ["failed", "rollback"].includes(outcome)
          ? r.failure || r.status
          : "",
        activeVersion: outcome === "superseded" ? null : r.current,
      };
      db.audit.unshift({
        time: finished,
        app: d.app,
        team: d.team,
        name: d.name,
        actor: "Agent",
        event: "v" + number + " · " + reasons[outcome],
      });
    }
  }
  for (const pipe of db.pipelines) {
    if (pipe.cancelled || pipe.completed) continue;
    for (const step of pipe.steps) {
      if (!step.results || step.completed) continue;
      if (
        step.results.every(
          (x) =>
            db.devices.find((d) => d.id === x.id)?.versions[x.version - 1]
              ?.outcome === "success",
        )
      )
        step.completed = Date.now();
    }
    if (pipe.steps.every((s) => s.completed)) {
      pipe.completed = Date.now();
      db.audit.unshift({
        time: pipe.completed,
        team: pipe.team,
        app: pipe.app,
        name: pipe.name,
        actor: "시스템",
        event: "파이프라인 완료",
      });
    }
  }
}
