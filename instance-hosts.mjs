import { execute, hash, token } from "./fleet.mjs";
function check(ok, message, code = 400) {
  if (!ok) throw Object.assign(Error(message), { code });
}
function label(v) {
  check(
    typeof v === "string" && v.trim() && v.trim().length <= 64,
    "이름은 1~64자여야 합니다.",
  );
  return v.trim();
}
export function indexHosts(store) {
  for (const h of store.db.instance_hosts || [])
    for (const x of h.instances)
      if (x.mode === "monitor")
        store.byKey.set(x.key, { ...x, monitorOnly: true });
}
export function hosts(db, user, input, reports, monitorReports) {
  check(user.role === "admin", "관리자 권한이 필요합니다.", 403);
  const { action, team } = input;
  check(db.teams.includes(team), "팀을 확인하세요.", 404);
  const list = (db.instance_hosts || []).filter((h) => h.team === team);
  const devices = new Map(
    db.devices.filter((x) => x.team === team).map((d) => [d.id, d]),
  );
  if (action === "list")
    return {
      hosts: list.map(({ id, name, instances }) => ({
        id,
        name,
        instances: instances.map(({ id, name, mode, port }) => {
          const d = devices.get(id),
            r = (mode === "monitor" ? monitorReports : reports).get(id),
            removed = mode === "managed" && !d;
          return {
            id,
            name: d?.name || name,
            mode,
            port,
            removed,
            disabled: d?.disabled,
            online: !removed && !d?.disabled && Date.now() - r?.seen < 8000,
            status: r?.status,
            agent: r?.agent,
            redVersion: r?.redVersion,
            seen: r?.seen,
            hostName: r?.hostName,
            generation: d?.generation,
          };
        }),
      })),
    };
  if (action === "remove") {
    const h = list.find((x) => x.id === input.id);
    check(h, "호스트를 찾을 수 없습니다.", 404);
    check(
      !h.instances.some((x) => devices.has(x.id)),
      "관리 인스턴스를 먼저 폐기하세요.",
      409,
    );
    db.instance_hosts = db.instance_hosts.filter((x) => x !== h);
    db.audit.unshift({
      team,
      name: h.name,
      time: Date.now(),
      actor: user.name,
      event: "호스트 등록 해제",
    });
    return { ok: true };
  }
  check(action === "create", "작업을 확인하세요.");
  const name = label(input.name),
    items = input.instances;
  check(
    !list.some((h) => h.name === name),
    "같은 이름의 호스트가 있습니다.",
    409,
  );
  check(
    Array.isArray(items) && items.length > 0 && items.length <= 32,
    "인스턴스는 1~32개까지 가능합니다.",
  );
  const ports = new Set(),
    names = new Set();
  const host = { id: token(), name, team, instances: [] };
  const instances = items.map((row) => {
    const title = label(row?.name),
      port = row.port,
      mode = row.mode;
    check(
      Number.isInteger(port) &&
        port >= 1024 &&
        port <= 65535 &&
        !ports.has(port),
      "포트 범위 또는 중복을 확인하세요.",
    );
    check(!names.has(title), "인스턴스 이름이 중복됩니다.");
    check(["monitor", "managed"].includes(mode), "관리 모드를 확인하세요.");
    ports.add(port);
    names.add(title);
    let id, secret;
    if (mode === "managed") {
      const result = execute(
        db,
        user,
        "/register",
        { name: title, team, app: input.app, group: input.group || name },
        reports,
      );
      id = result.id;
      secret = result.secret;
      const d = db.devices.at(-1);
      d.instanceHost = host.id;
      d.instancePort = port;
      host.instances.push({ id, name: title, mode, port });
    } else {
      id = token();
      secret = token();
      host.instances.push({ id, name: title, mode, port, key: hash(secret) });
    }
    return { id, name: title, mode, port, token: secret };
  });
  db.instance_hosts = [host, ...(db.instance_hosts || [])];
  db.audit.unshift({
    team,
    name,
    time: Date.now(),
    actor: user.name,
    event: "호스트 등록 · " + instances.length + "개",
  });
  return {
    id: host.id,
    manifest: { format: "flow-instances-v1", host: host.id, instances },
  };
}
