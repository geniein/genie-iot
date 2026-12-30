import { WebSocketServer } from "ws";
import { createHash } from "node:crypto";
import { identify } from "./auth.mjs";
const fail = (message, code = 400) => {
  throw Object.assign(Error(message), { code });
};
const hash = (s) => createHash("sha256").update(s).digest("hex");
const level = (s) =>
  s
    .match(/\b(fatal|error|warn|warning|debug|trace|info)\b/i)?.[1]
    .toLowerCase()
    .replace("warning", "warn") || "info";
function authorize(db, user, id) {
  const d = db.devices.find((x) => x.id === id);
  if (
    !d ||
    !(
      user?.role === "admin" ||
      (user?.role === "operator" &&
        user.team === d.team &&
        (!user.project || user.project === d.app))
    )
  )
    fail("로그 조회 권한이 없습니다.", 403);
  return d;
}
function mask(d, s) {
  const secrets = Object.values(d.env || {})
    .filter((v) => typeof v === "string" && v)
    .sort((a, b) => b.length - a.length);
  if (!secrets.length) return s;
  return s
    .replace(
      new RegExp(secrets.map((v) => RegExp.escape(v)).join("|"), "g"),
      "••••",
    )
    .slice(0, 2000);
}
function filters(p, admin) {
  const a = [p.id],
    where = ["instance=$1"];
  const add = (sql, v) => where.push(sql + " $" + a.push(v));
  if (!admin) where.push("source='node-red'");
  if (p.source === "software") where.push("source<>'node-red'");
  else if (p.source) add("source=", String(p.source).slice(0, 64));
  if (p.level) add("severity=", String(p.level).slice(0, 12));
  if (p.q)
    where.push(
      "strpos(lower(message),lower($" +
        a.push(String(p.q).slice(0, 160)) +
        "))>0",
    );
  for (const [k, cond] of Object.entries({
    from: "occurred>=",
    to: "occurred<=",
    before: "seq<",
    after: "seq>",
  })) {
    if (p[k] == null) continue;
    if (!Number.isSafeInteger(p[k]) || p[k] < 0)
      fail("시간 또는 조회 위치 오류");
    add(cond, p[k]);
  }
  return { a, where: where.join(" AND ") };
}
export function runtimeLogs(store, serialize, host) {
  const sql = store.sql,
    acks = new Map(),
    saving = new Map(),
    legacy = new Map();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  async function read(user, p) {
    authorize(store.db, user, p.id);
    if (p.action === "retain") {
      if (user.role !== "admin") fail("관리자만 변경할 수 있습니다.", 403);
      if (!Number.isInteger(p.days) || p.days < 1 || p.days > 365)
        fail("1~365일을 입력하세요.");
      await sql.query(
        "INSERT INTO log_policy VALUES($1,$2) ON CONFLICT(instance) DO UPDATE SET days=excluded.days",
        [p.id, p.days],
      );
      await prune(p.id);
      return { days: p.days };
    }
    const { a, where } = filters(p, user.role === "admin");
    const days =
      (await sql.query("SELECT days FROM log_policy WHERE instance=$1", [p.id]))
        .rows[0]?.days || 30;
    const cutoff = Date.now() - days * 86400000;
    const limit = p.action === "export" ? 10000 : p.compact ? 12 : 250;
    const { rows } = await sql.query(
      "SELECT seq::float8 AS id, occurred::float8 AS time,source,severity AS level,message FROM runtime_logs WHERE " +
        where +
        " AND occurred >= $" +
        a.push(cutoff) +
        " ORDER BY seq " +
        (p.after != null ? "ASC" : "DESC") +
        " LIMIT " +
        (limit + 1),
      a,
    );
    const more = rows.length > limit;
    if (more) rows.pop();
    if (p.after == null) rows.reverse();
    return { rows, more, days };
  }
  let nextPrune = 0;
  async function prune(id = null) {
    if (!id && Date.now() < nextPrune) return;
    if (!id) nextPrune = Date.now() + 300000;
    await sql.query(
      "DELETE FROM runtime_logs WHERE seq IN (SELECT l.seq FROM runtime_logs l LEFT JOIN log_policy p USING(instance) WHERE ($1::text IS NULL OR l.instance=$1) AND occurred < $2::bigint - coalesce(days,30)*86400000::bigint LIMIT 20000)",
      [id, Date.now()],
    );
  }
  async function write(d, source, batch) {
    if (!batch.length) return;
    const rows = batch.map((x) => ({
      id: x.id,
      t: Math.min(x.time, Date.now() + 60000),
      s: level(x.message),
      m: mask(d, x.message.replaceAll("\0", "").slice(0, 2000).toWellFormed()),
    }));
    const r = await sql.query(
      "INSERT INTO runtime_logs(instance,source,event_id,occurred,severity,message) SELECT $1,$2,id,t,s,m FROM jsonb_to_recordset($3::jsonb) AS r(id text,t bigint,s text,m text) ON CONFLICT DO NOTHING",
      [d.id, source, JSON.stringify(rows)],
    );
    if (r.rowCount)
      for (const ws of wss.clients)
        if (ws.device === d.id && ws.readyState === 1) ws.refresh();
  }
  function ingest(d, r) {
    const id = d.id;
    let batch = r.logBatch;
    const old = !Array.isArray(batch);
    if (old) {
      const prev = legacy.get(id) || [],
        lines = Array.isArray(r.logs)
          ? r.logs.slice(-60).map((s) => String(s).slice(0, 2000))
          : [];
      let overlap = Math.min(prev.length, lines.length);
      while (overlap && !prev.slice(-overlap).every((s, i) => lines[i] === s))
        overlap--;
      if (saving.has(id)) return;
      legacy.set(id, lines);
      const time = Date.now();
      batch = lines.slice(overlap).map((message, i) => ({
        message,
        time,
        id: "legacy-" + time + "-" + i,
      }));
    }
    if (
      !batch.length ||
      batch.length > 64 ||
      !batch.every(
        (x) =>
          typeof x?.id === "string" &&
          /^[a-z0-9-]{1,96}$/.test(x.id) &&
          Number.isSafeInteger(x.time) &&
          x.time >= 0 &&
          typeof x.message === "string" &&
          x.message.length <= 4000,
      )
    )
      return;
    const last = batch.at(-1).id;
    if (!old && acks.get(id) === last) return last;
    // Distinct batches may arrive before the previous transaction commits.
    // Suppress only retries of the same batch and never acknowledge uncommitted rows.
    const pending = saving.get(id) || new Set();
    if (!pending.has(last) && pending.size < 8) {
      pending.add(last);
      saving.set(id, pending);
      serialize(async () => {
        if (store.byId.get(id)?.key !== d.key) return;
        await write(d, "node-red", batch);
        if (!old) acks.set(id, last);
      })
        .catch((e) => {
          if (old) legacy.delete(id);
          console.error("로그 저장 실패", e.code);
        })
        .finally(() => {
          pending.delete(last);
          if (!pending.size) saving.delete(id);
        });
    }
    return acks.get(id);
  }
  async function apps(d, entries) {
    if (!Array.isArray(entries?.reports)) return;
    for (const plan of store.db.catalog.filter(
      (x) =>
        x.kind === "software-plan" && x.device === d.id && x.team === d.team,
    )) {
      const r = entries.reports.find((x) => x?.revision === plan.revision);
      if (!r?.logs) continue;
      const lines = Array.isArray(r.events)
        ? r.events.slice(0, 100).filter((x) => typeof x === "string")
        : String(r.logs).slice(-3000).split(/\r?\n/);
      const rows = lines.filter(Boolean).map((s) => {
        const m = s.match(/^(\d{4}-\d\d-\d\dT[\d:.]+Z) (.*)$/);
        return {
          id: hash(m ? s : plan.revision + s),
          time: Date.parse(m?.[1]) || Date.now(),
          message: m ? m[2] : s,
        };
      });
      await write(d, "app:" + plan.app, rows);
    }
  }
  function upgrade(req, socket, head) {
    if (req.headers.host !== host || req.headers.origin !== "http://" + host)
      return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("error", () => ws.terminate());
      const timer = setTimeout(() => ws.terminate(), 5000);
      let heartbeat;
      ws.once("close", () => {
        clearTimeout(timer);
        clearInterval(heartbeat);
      });
      ws.once("message", (raw) => {
        try {
          const { key, id, query } = JSON.parse(raw);
          if (typeof key !== "string") throw Error();
          const check = () => authorize(store.db, identify(store.db, key), id);
          check();
          ws.device = id;
          clearTimeout(timer);
          let busy = false,
            again = false,
            cursor;
          ws.refresh = () => {
            if (busy) {
              again = true;
              return;
            }
            busy = true;
            serialize(async () => {
              const user = identify(store.db, key);
              const result = await read(user, {
                ...query,
                action: "list",
                id,
                after: cursor,
                before: undefined,
              });
              result.delta = cursor != null;
              if (result.rows.length) cursor = result.rows.at(-1).id;
              if (result.delta && result.more) again = true;
              check();
              if (ws.bufferedAmount > 1000000) return ws.terminate();
              if (ws.readyState === 1 && (!result.delta || result.rows.length))
                ws.send(JSON.stringify(result));
            })
              .catch(() => ws.close(1008))
              .finally(() => {
                busy = false;
                if (again && ws.readyState === 1) {
                  again = false;
                  ws.refresh();
                }
              });
          };
          ws.refresh();
          heartbeat = setInterval(() => {
            try {
              check();
              ws.ping();
            } catch {
              ws.close(1008);
            }
          }, 10000);
        } catch {
          ws.close(1008);
        }
      });
    });
  }
  return {
    read,
    ingest,
    apps,
    upgrade,
    prune,
    remove(id) {
      legacy.delete(id);
      acks.delete(id);
    },
    close() {
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
