import { check, operation } from "./operations.mjs";
import { catalog, switchRuntime } from "./runtime-releases.mjs";
import { command, canInstall } from "./software.mjs";

const numeric = (a, b) => a.localeCompare(b, "en", { numeric: true });
const newer = (list, current) =>
  current &&
  list
    .filter((x) => numeric(x.version, current) > 0)
    .sort((a, b) => numeric(b.version, a.version))[0];
export function inventory(db, user, team, reports) {
  check(user.role === "admin" && db.teams.includes(team), "관리자 전용", 403);
  const now = Date.now(),
    rows = [],
    releases = catalog();
  const entries = db.catalog.filter((x) => x.team === team);
  const agents = entries.filter(
    (x) =>
      x.kind === "release" &&
      x.approved &&
      !x.revoked &&
      x.expires > now &&
      x.channel === "stable",
  );
  const packages = new Map(
    entries.filter((x) => x.kind === "software").map((x) => [x.id, x]),
  );
  const campaigns = new Map();
  for (const c of db.campaigns)
    if (c.team === team && !["done", "cancelled"].includes(c.status))
      for (const t of c.targets) if (!t.done) campaigns.set(t.id, c);
  const plans = new Map();
  for (const p of entries)
    if (p.kind === "software-plan") {
      if (!plans.has(p.device)) plans.set(p.device, []);
      plans.get(p.device).push(p);
    }
  for (const d of db.devices) {
    if (d.team !== team || d.monitorOnly) continue;
    const r = reports.get(d.id) || {},
      c = campaigns.get(d.id),
      j = d.upgrade,
      m = d.runtimeChange;
    const apps = plans.get(d.id) || [];
    const busy =
      c ||
      m?.pending ||
      (j && !j.result && j.expires > now) ||
      apps.some(
        (p) =>
          p.waiting || p.paused || ["pending", "recovering"].includes(p.status),
      );
    const reason = d.disabled
      ? "사용 중지"
      : d.pendingApproval
        ? "승인 대기"
        : !(now - r.seen < 8000)
          ? "오프라인"
          : busy
            ? "다른 업데이트 진행 중"
            : d.deployLocked
              ? "배포 잠금"
              : d.editorHash
                ? "편집 중"
                : d.transfer || d.migration?.active
                  ? "이관 중"
                  : r.stateError || r.failure
                    ? "장치 오류"
                    : r.applied !== d.generation
                      ? "명령 적용 대기"
                      : "";
    function add(
      kind,
      title,
      current,
      target,
      active,
      failed,
      extra,
      revision = "",
    ) {
      const blocked = reason || extra;
      const state = failed
        ? "failed"
        : active
          ? "running"
          : blocked
            ? "blocked"
            : target
              ? "ready"
              : "idle";
      rows.push({
        id: d.id,
        name: d.name,
        app: d.app,
        group: d.group,
        kind,
        title,
        current: current || "",
        version: target?.version || "",
        release: target?.id || target?.sha256 || "",
        generation: d.generation,
        revision,
        state,
        detail:
          failed ||
          active ||
          blocked ||
          (target ? "업데이트 가능" : current ? "새 버전 없음" : "버전 미확인"),
        eligible: !!target && !blocked && !active,
      });
    }
    const agent = newer(
      agents.filter(
        (x) => x.platform === r.targetPlatform && x.arch === r.targetArch,
      ),
      r.agent,
    );
    add(
      "agent",
      "Agent",
      r.agent,
      agent,
      c
        ? c.version + " · " + c.status
        : j && !j.result && j.expires > now
          ? j.version + " · 업데이트 중"
          : "",
      c?.status === "blocked"
        ? c.reason || "캠페인 중단"
        : j &&
            ((!j.result && j.expires <= now) ||
              ["rollback", "rejected"].includes(j.result))
          ? "이전 업데이트 실패"
          : "",
      d.hostKey || !r.managedUpdates
        ? "관리형 업데이트 미지원"
        : d.running && r.status !== "실행 중"
          ? "런타임 확인 필요"
          : "",
    );
    add(
      "runtime",
      "Node-RED",
      r.redVersion,
      newer(releases, r.redVersion),
      m?.pending ? m.to + " · 전환 중" : "",
      ["retained", "failed"].includes(m?.outcome) ? "이전 전환 실패" : "",
      !r.releaseCapable ||
        r.runtimeDriver === "docker" ||
        !(d.hostKey || d.identity)
        ? "버전 전환 미지원"
        : !d.running ||
            r.status !== "실행 중" ||
            r.current !== d.versions.length
          ? "정상 실행 필요"
          : "",
    );
    for (const p of apps) {
      const current = packages.get(p.current),
        target = packages.get(p.target);
      const best =
        current &&
        newer(
          [...packages.values()].filter(
            (x) =>
              x.approved &&
              !x.archived &&
              x.app === p.app &&
              x.runtime === current.runtime &&
              x.arch === current.arch &&
              (x.platform || "linux") === (current.platform || "linux"),
          ),
          current.version,
        );
      add(
        "software",
        p.app,
        current?.version,
        best,
        p.waiting || p.paused || ["pending", "recovering"].includes(p.status)
          ? (target?.version || "") + " · 적용 대기"
          : "",
        p.status === "failed" ? "배포 실패" : "",
        !p.running
          ? "중지됨"
          : best && !canInstall(d.id, best)
            ? "연결·장치 허용 정책 확인"
            : "",
        p.revision,
      );
    }
  }
  return rows;
}
export async function update(db, user, p, reports) {
  const { team, targets } = p;
  const rows = inventory(db, user, team, reports);
  check(
    Array.isArray(targets) && targets.length > 0 && targets.length <= 100,
    "1~100개를 선택하세요.",
  );
  const ids = new Set(targets.map((x) => x?.id));
  check(ids.size === targets.length, "장치 중복 선택");
  const selected = targets.map((t) => {
    const x = rows.find(
      (x) => x.id === t?.id && x.kind === t.kind && x.title === t.title,
    );
    check(
      x?.eligible &&
        [
          "generation",
          "revision",
          "release",
          "current",
          "version",
          "app",
          "group",
        ].every((k) => x[k] === t[k]),
      "대상 버전이나 장치 상태가 변경됐습니다. 새로고침하세요.",
      409,
    );
    return x;
  });
  const first = selected[0];
  check(
    selected.every(
      (x) =>
        x.kind === first.kind &&
        x.release === first.release &&
        x.app === first.app &&
        x.group === first.group,
    ),
    "동일한 프로젝트·그룹·배포본만 선택하세요.",
  );
  if (first.kind === "runtime") {
    check(selected.length === 1, "Node-RED는 한 대씩 전환하세요.");
    return switchRuntime(
      db,
      user,
      {
        action: "switch",
        expected: first.generation,
        id: first.id,
        version: first.version,
      },
      reports,
    );
  }
  const devices = selected.map((x) => db.devices.find((d) => d.id === x.id));
  const scoped = { ...db, devices };
  if (first.kind === "agent") {
    const result = await operation(
      scoped,
      user,
      {
        team,
        action: "campaign",
        id: first.release,
        app: first.app,
        group: first.group,
        ids: [...ids],
        start: Date.now(),
        duration: 60,
        interval: 1,
        batch: 1,
      },
      reports,
    );
    const campaign = db.campaigns.find((c) => c.id === result.id);
    const generations = new Map(selected.map((x) => [x.id, x.generation]));
    for (const target of campaign.targets)
      target.expectedGeneration = generations.get(target.id);
    return result;
  }
  return command(scoped, user, {
    team,
    action: "deploy",
    id: first.release,
    group: first.group,
    targets: selected,
  });
}
