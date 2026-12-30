import { execute, validate } from "./fleet.mjs";
import { checkPath } from "./rollout.mjs";
import { isDeepStrictEqual } from "node:util";

function check(ok, message, code = 409) {
  if (!ok) throw Object.assign(Error(message), { code });
}
function clean(flows) {
  return JSON.parse(JSON.stringify(flows), (key, v) =>
    key === "credentials" ? undefined : v,
  );
}
export function sidebar(db, user, id, input, reports, port) {
  const d = db.devices.find((x) => x.id === id);
  check(
    d?.editorHash &&
      !d.disabled &&
      !d.pendingApproval &&
      (user?.role === "admin" ||
        (user?.role === "operator" &&
          !d.hostKey &&
          user.team === d.team &&
          (!user.project || user.project === d.app))),
    "편집 권한이 없습니다.",
    403,
  );
  const r = reports.get(id) || {};
  const online = Date.now() - r.seen < 8000;
  if (input.action === "connection") return { online };
  const snaps = db.library.filter(
    (x) =>
      x.team === d.team &&
      (!user.project || user.role === "admin" || x.app === user.project),
  );
  const current = d.versions[r.current - 1] || d.versions.at(-1);
  const version = (n) =>
    Number.isInteger(n) && n > 0 ? d.versions[n - 1] : null;
  const target = input.snapshot
    ? snaps.find((x) => x.id === input.snapshot)
    : version(input.version);
  const secrets = Object.values(d.env || {})
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  const pattern = secrets.length
    ? new RegExp(secrets.map((s) => RegExp.escape(s)).join("|"), "g")
    : null;
  const state = {
    lastSnapshot: snaps[0]?.id || null,
    id,
    name: d.name,
    team: d.team,
    app: d.app,
    group: d.group,
    generation: d.generation,
    online,
    current: r.current || 0,
    agent: r.agent,
    red: r.redVersion,
    locked: !!d.deployLocked,
    diagnostics: {
      cpu: r.cpu,
      memory: r.total > 0 ? (100 * r.memory) / r.total : null,
      disk: r.disk,
      healthy: r.healthySeconds,
      retries: r.retriesUsed,
      limit: r.restartLimitApplied,
      retryIn: r.retryInSeconds,
      misses: r.watchdogMisses,
      restarts: r.restarts,
      reconnects: r.reconnects,
      offline: r.lastOfflineSeconds,
      seen: r.seen,
      warnings: [
        r.cpuHigh && "CPU 90% 이상 지속",
        r.ramHigh && "메모리 90% 이상 지속",
        r.diskLow && "디스크 여유 부족",
        r.stateError && "복구 상태 저장 실패",
        r.failure && "실행 오류 · 플랫폼에서 확인",
      ].filter(Boolean),
      events: (r.agentEvents || [])
        .slice(-6)
        .reverse()
        .map(({ time, kind, version }) => ({ time, kind, version })),
    },
    platform: "http://127.0.0.1:" + port + "/",
    env: Object.keys(d.env || {}).sort(),
    logs: (r.logs || []).slice(-60).map((line) => {
      return pattern ? String(line).replace(pattern, "••••") : String(line);
    }),
  };
  if (input.action === "status") return state;
  if (input.action === "list")
    return {
      ...state,
      versions: d.versions
        .map(({ actor, time, outcome }, i) => ({
          version: i + 1,
          actor,
          time,
          outcome,
        }))
        .reverse(),
      library: snaps.map(
        ({ id: snapshot, sourceId, source, app, name, actor, time }) => ({
          snapshot,
          local: sourceId === id,
          source,
          app,
          name,
          actor,
          time,
        }),
      ),
    };
  if (input.action === "compare") {
    check(target, "비교할 항목이 없습니다.", 404);
    const from = version(input.from);
    check(input.from == null || from, "기준 버전이 없습니다.", 404);
    if (!from) validate(input.flows);
    const index = (flows) => new Map(clean(flows).map((n) => [n.id, n]));
    const before = index(from ? from.flows : input.flows),
      after = index(target.flows);
    const changes = [];
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const a = before.get(key),
        b = after.get(key);
      if (isDeepStrictEqual(a, b)) continue;
      const n = b || a;
      changes.push({
        kind: !a ? "추가" : !b ? "삭제" : "변경",
        type: n.type,
        name: n.name || n.label || n.id,
      });
    }
    return { changes };
  }
  check(
    input.expected === d.generation,
    "장치 상태가 바뀌었습니다. 새로고침하세요.",
  );
  if (input.action === "save") {
    const flows = clean(input.flows);
    validate(flows);
    let healthPath = current?.healthPath || "";
    try {
      checkPath(healthPath, flows);
    } catch {
      healthPath = "";
    }
    return execute(
      db,
      user,
      "/snapshot",
      {
        id,
        healthPath,
        name: input.name,
        expected: d.generation,
        flows,
        profile: current?.profile || "",
        note: "Node-RED 사이드바에서 저장",
      },
      reports,
    );
  }
  check(input.action === "restore" && target, "복원할 항목이 없습니다.", 404);
  check(
    state.online && r.applied === d.generation,
    "장치 연결과 적용 상태를 확인하세요.",
  );
  return execute(
    db,
    user,
    "/restore",
    {
      id,
      expected: d.generation,
      ...(input.snapshot
        ? { snapshot: input.snapshot }
        : { version: input.version }),
    },
    reports,
  );
}
