import { token } from "./fleet.mjs";
const defaults = {
  cpu: 90,
  ram: 90,
  disk: 90,
  factory: "",
  line: "",
  equipment: "",
  transport: "",
  path: "",
  connected: false,
};
const deny = (message, code = 400) => {
  throw Object.assign(Error(message), { code });
};
export async function monitor(sql, mark = () => {}) {
  const rules = new Map(),
    events = new Map(),
    timers = new Map(),
    start = Date.now();
  for (const row of (await sql.query("SELECT * FROM monitor_rules")).rows)
    rules.set(row.instance, row);
  for (const row of (
    await sql.query(
      "SELECT * FROM incidents WHERE resolved IS NULL OR resolved>$1 ORDER BY opened DESC",
      [start - 30 * 86400000],
    )
  ).rows) {
    for (const k of ["opened", "acknowledged", "resolved"])
      if (row[k]) row[k] = Number(row[k]);
    const list = events.get(row.instance) || [];
    if (!row.resolved || list.length < 50) list.push(row);
    events.set(row.instance, list);
  }
  const rule = (id) => rules.get(id) || defaults;
  const read = (id) => events.get(id) || [];
  async function connectDevices(ids) {
    const fresh = ids.filter((id) => !rule(id).connected);
    if (!fresh.length) return;
    await sql.query(
      "INSERT INTO monitor_rules(instance,connected) SELECT unnest($1::text[]),true ON CONFLICT(instance) DO UPDATE SET connected=true",
      [fresh],
    );
    for (const id of fresh) {
      rules.set(id, { ...rule(id), connected: true });
      mark(id);
    }
  }
  async function evaluate(d, r, now) {
    const id = d.id;
    if (d.disabled) {
      for (const event of read(id).filter((e) => !e.resolved)) {
        await sql.query("UPDATE incidents SET resolved=$2 WHERE id=$1", [
          event.id,
          now,
        ]);
        event.resolved = now;
        mark(id);
      }
      timers.delete(id);
      return;
    }
    if (r && !rule(id).connected) await connectDevices([id]);
    const config = rule(id);
    if (!config.connected) return;
    if (r?.transport && r.transport !== config.transport) {
      await sql.query(
        "UPDATE monitor_rules SET transport=$2 WHERE instance=$1",
        [id, r.transport],
      );
      rules.set(id, { ...config, transport: r.transport });
      mark(id);
    }
    const list = read(id);
    events.set(id, list);
    const since = timers.get(id) || {};
    timers.set(id, since);
    async function check(kind, bad, message, delay = 0) {
      const active = list.find((e) => e.kind === kind && !e.resolved);
      if (!bad) delete since[kind];
      if (bad === null) return;
      if (bad) {
        since[kind] ??= now;
        if (active || now - since[kind] < delay) return;
        const event = { id: token(), instance: id, kind, message, opened: now };
        await sql.query(
          "INSERT INTO incidents(id,instance,kind,message,opened) VALUES($1,$2,$3,$4,$5)",
          [event.id, id, kind, message, now],
        );
        list.unshift(event);
        mark(id);
      } else if (active) {
        await sql.query("UPDATE incidents SET resolved=$2 WHERE id=$1", [
          active.id,
          now,
        ]);
        active.resolved = now;
        mark(id);
      }
    }
    const offline = now - (r?.seen ?? start) >= 15000;
    await check(
      "offline",
      offline || (!r ? null : false),
      (r?.transport || config.transport || "Agent") +
        " 응답이 15초 이상 없습니다",
    );
    if (!r || now - r.seen >= 8000) {
      delete since.cpu;
      delete since.ram;
      delete since.disk;
      return;
    }
    await check(
      "runtime",
      d.running &&
        !!(
          r.failure ||
          ["프로세스 종료", "복원 실패", "배포 실패"].includes(r.status)
        ),
      r.failure || r.status,
    );
    await check(
      "reserve",
      !!d.reserveMiB &&
        Number.isFinite(r.availableBytes) &&
        r.availableBytes < d.reserveMiB * 1048576,
      "배포 최소 여유 공간 미달 · " + d.reserveMiB + " MiB",
    );
    await check(
      "watchdog",
      !!d.watchdog && r.watchdogMisses >= 2,
      "HTTP 상태 검사 연속 무응답",
    );
    const failed = (r.equipment || []).filter((x) =>
      ["invalid", "refused", "unavailable"].includes(x.state),
    );
    await check(
      "equipment",
      r.equipment?.length ? failed.length > 0 : null,
      "현장 연결 확인 필요 · " + failed.map((x) => x.name).join(", "),
    );
    await check("storage", !!r.stateError, "Agent 상태 저장 실패");
    const watching =
      config.path && config.path === d.versions.at(-1)?.healthPath && d.running;
    await check(
      "http",
      !watching
        ? false
        : r.probePath !== config.path ||
            r.applied !== d.generation ||
            !r.probeCode
          ? null
          : r.probeCode < 200 || r.probeCode >= 300,
      config.path +
        " · " +
        (r.probeCode === -1 ? "연결 실패" : "HTTP " + r.probeCode),
    );
    for (const [key, value, label] of [
      ["cpu", r.cpu, "CPU"],
      ["disk", r.disk, "디스크"],
      ["ram", r.total > 0 ? (100 * r.memory) / r.total : NaN, "메모리"],
    ]) {
      await check(
        key,
        Number.isFinite(value) ? value >= config[key] : null,
        label + " 사용률 " + config[key] + "% 이상 30초 지속",
        30000,
      );
    }
    if (list.length > 50)
      events.set(
        id,
        list.filter((e, i) => i < 50 || !e.resolved),
      );
  }
  function saveRule(id, { cpu, ram, path, disk, factory, line, equipment }) {
    return sql.query(
      "INSERT INTO monitor_rules(instance,cpu,ram,path,disk,factory,line,equipment) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(instance) DO UPDATE SET cpu=$2,ram=$3,path=$4,disk=$5,factory=$6,line=$7,equipment=$8",
      [id, cpu, ram, path, disk, factory, line, equipment],
    );
  }
  function acceptRule(id, settings) {
    rules.set(id, { ...rule(id), ...settings });
    timers.delete(id);
  }
  return {
    saveRule,
    acceptRule,
    rule,
    read,
    evaluate,
    connectDevices,
    remove(id) {
      rules.delete(id);
      events.delete(id);
      timers.delete(id);
    },
    async command(route, user, db, input) {
      const d = db.devices.find((x) => x.id === input.id);
      if (
        !d ||
        !(
          user.role === "admin" ||
          (user.role === "operator" &&
            user.team === d.team &&
            (!user.project || user.project === d.app))
        )
      )
        deny("관리 권한이 없습니다.", 403);
      if (route === "/ack") {
        const e = read(d.id).find((x) => x.id === input.event);
        if (!e || e.resolved || e.acknowledged)
          deny("이미 처리된 알림입니다.", 409);
        const now = Date.now();
        await sql.query(
          "UPDATE incidents SET acknowledged=$2,actor=$3 WHERE id=$1",
          [e.id, now, user.name],
        );
        Object.assign(e, { acknowledged: now, actor: user.name });
      } else {
        if (user.role !== "admin" && d.hostKey)
          deny("관리자 권한이 필요합니다.", 403);
        const prev = rule(d.id);
        const { cpu, ram, path, disk = prev.disk } = input;
        const location = ["factory", "line", "equipment"].map(
          (k) => input[k] ?? prev[k],
        );
        if (
          location.some(
            (x) =>
              typeof x !== "string" || x.length > 64 || /[\x00-\x1f]/.test(x),
          )
        )
          deny("위치 이름은 64자 이내로 입력하세요.");
        const [factory, line, equipment] = location.map((x) => x.trim());
        if ((line && !factory) || (equipment && !line))
          deny("공장, 라인, 설비 순으로 입력하세요.");
        if (
          ![cpu, ram, disk].every(
            (x) => Number.isInteger(x) && x >= 1 && x <= 100,
          ) ||
          typeof path !== "string" ||
          (path && path !== d.versions.at(-1)?.healthPath)
        )
          deny("임계값과 배포된 상태 확인 경로를 확인하세요.");
        const settings = { cpu, ram, path, disk, factory, line, equipment };
        await saveRule(d.id, settings);
        acceptRule(d.id, settings);
      }
      mark(d.id);
      return { ok: true };
    },
  };
}
