import http from "node:http";
import { live } from "./rollout.mjs";
import { token } from "./fleet.mjs";

const safe = (p) =>
  typeof p === "string" &&
  /^\/[a-zA-Z0-9_/-]{1,100}$/.test(p) &&
  !p.includes("//") &&
  !/^\/editor(\/|$)/.test(p);
export function traffic(config, getDb, reports) {
  if (!config) return null;
  const { port, blue, green, path } = JSON.parse(config);
  if (
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    !safe(path) ||
    !blue ||
    !green ||
    blue === green
  )
    throw Error("FLOW_TRAFFIC 설정 오류");
  const ids = [blue, green];
  const pair = (db) => ids.map((id) => db.devices.find((d) => d.id === id));
  const record = (db) =>
    db.catalog.find(
      (x) =>
        x.kind === "traffic" &&
        x.blue === blue &&
        x.green === green &&
        x.path === path,
    );
  function target(db, id) {
    const [a, b] = pair(db);
    if (!a || !b || a.team !== b.team || a.app !== b.app || !ids.includes(id))
      return null;
    const d = id === blue ? a : b;
    const v = d.versions.at(-1);
    if (
      !d.hostKey ||
      d.disabled ||
      d.pendingApproval ||
      !d.running ||
      d.editorHash ||
      !Number.isInteger(d.port) ||
      d.port === port ||
      !safe(v?.healthPath) ||
      !live(d, reports.get(id), d.versions.length, d.generation)
    )
      return null;
    // Restrict simultaneous execution to simple HTTP-only flows.
    if (
      !v.flows.every((n) =>
        [
          "tab",
          "http in",
          "http response",
          "change",
          "template",
          "switch",
          "comment",
          "group",
        ].includes(n.type),
      ) ||
      !v.flows.some(
        (n) => n.type === "http in" && n.method === "get" && n.url === path,
      )
    )
      return null;
    return d;
  }
  const healthy = new Map();
  let checking = false;
  async function poll() {
    if (checking) return;
    checking = true;
    try {
      await Promise.all(
        ids.map(async (id) => {
          const d = target(getDb(), id);
          if (!d) {
            healthy.delete(id);
            return;
          }
          try {
            const response = await fetch(
              "http://127.0.0.1:" + d.port + d.versions.at(-1).healthPath,
              { redirect: "manual", signal: AbortSignal.timeout(1000) },
            );
            await response.body?.cancel();
            if (!response.ok) throw Error();
            const prev = healthy.get(id);
            healthy.set(id, {
              generation: d.generation,
              count: prev?.generation === d.generation ? prev.count + 1 : 1,
              at: Date.now(),
            });
          } catch {
            healthy.delete(id);
          }
        }),
      );
    } finally {
      checking = false;
    }
  }
  function ready(db, id) {
    const d = target(db, id),
      h = healthy.get(id);
    return d &&
      h?.generation === d.generation &&
      h.count >= 2 &&
      Date.now() - h.at < 5000
      ? d
      : null;
  }
  function view(db) {
    const row = record(db);
    const preferred = row?.preferred || blue;
    const standby = preferred === blue ? green : blue;
    const active = ready(db, preferred) || ready(db, standby);
    return {
      port,
      path,
      preferred,
      active: active?.id,
      revision: row?.revision || "",
      slots: ids.map((id) => ({
        id,
        name: db.devices.find((d) => d.id === id)?.name,
        ready: !!ready(db, id),
      })),
    };
  }
  function change(db, user, p) {
    if (user.role !== "admin")
      throw Object.assign(Error("관리자 전용"), { code: 403 });
    const state = view(db);
    if (p.action === "status") return state;
    const d = ready(db, p.id);
    if (
      !d ||
      p.action !== "switch" ||
      p.revision !== state.revision ||
      p.expected !== d.generation
    )
      throw Object.assign(Error("대상 버전과 상태를 확인하세요."), {
        code: 409,
      });
    let row = record(db);
    if (!row) {
      row = { kind: "traffic", blue, green, path, team: d.team, id: token() };
      db.catalog.unshift(row);
    }
    row.preferred = d.id;
    row.revision = token();
    db.audit.unshift({
      team: d.team,
      app: d.app,
      actor: user.name,
      name: d.name,
      event: "HTTP 우선 대상 전환 · " + path,
      time: Date.now(),
    });
    return { ok: true };
  }
  const server = http.createServer((req, res) => {
    const db = getDb();
    const d = ready(db, view(db).active);
    if (
      req.method !== "GET" ||
      req.url !== path ||
      req.headers.host !== "127.0.0.1:" + port
    ) {
      res.writeHead(404);
      return res.end();
    }
    if (!d) {
      res.writeHead(503);
      return res.end();
    }
    const upstream = http.get(
      {
        host: "127.0.0.1",
        port: d.port,
        path,
        signal: AbortSignal.timeout(15000),
      },
      (r) => {
        res.writeHead(r.statusCode, {
          "Content-Type": r.headers["content-type"] || "text/plain",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
          "Content-Security-Policy": "sandbox; default-src 'none'",
        });
        r.on("error", () => res.destroy());
        r.pipe(res);
      },
    );
    upstream.on("error", () => {
      healthy.delete(d.id);
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    res.on("close", () => upstream.destroy());
  });
  return {
    change,
    poll,
    server,
    start() {
      server.listen(port, "127.0.0.1");
      const timer = setInterval(poll, 2000);
      server.on("close", () => clearInterval(timer));
    },
  };
}
