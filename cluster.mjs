import net from "node:net";
import { fork } from "node:child_process";
import { hash, token } from "./fleet.mjs";
import { needsWork } from "./command-queue.mjs";
function pool(role) {
  const nodes = new Set();
  let cursor = 0,
    closing = false;
  function spawn() {
    if (closing) return;
    const node = fork("./cluster-node.mjs", [], {
      env: {},
      serialization: "advanced",
    });
    nodes.add(node);
    const calls = new Map();
    node.on("message", (message) => {
      if (message.ready) {
        node.ready = true;
        process.send?.({ role, pid: node.pid, owner: process.pid });
        return;
      }
      const cb = calls.get(message.id);
      if (cb) cb(message);
    });
    node.call = (payload) =>
      new Promise((resolve, reject) => {
        const id = token();
        const timer = setTimeout(() => {
          node.kill("SIGKILL");
          calls.get(id)?.({ error: "처리 시간 초과", code: 503 });
        }, 5000);
        calls.set(id, (msg) => {
          clearTimeout(timer);
          calls.delete(id);
          if (msg.error)
            reject(Object.assign(Error(msg.error), { code: msg.code }));
          else resolve(msg);
        });
        node.send({ ...payload, id }, (err) => {
          if (err) node.kill();
        });
      });
    node.on("error", () => node.kill());
    node.on("exit", () => {
      nodes.delete(node);
      for (const cb of calls.values())
        cb({ error: "처리 프로세스 종료", code: 503 });
      if (!closing) setTimeout(spawn, 300).unref();
    });
  }
  spawn();
  spawn();
  return {
    select(pid) {
      const live = [...nodes].filter(
        (n) => n.ready && n.connected && !n.killed,
      );
      if (!live.length) throw Object.assign(Error("대기 중"), { code: 503 });
      return (
        live.find((n) => n.pid === Number(pid)) || live[cursor++ % live.length]
      );
    },
    close() {
      closing = true;
      for (const n of nodes) n.kill();
    },
  };
}
export async function fence(sql, leases) {
  for (const { shard, owner, epoch } of leases) {
    const { rowCount } = await sql.query(
      "SELECT 1 FROM queue_leases WHERE shard=$1 AND owner=$2 AND epoch=$3 AND expires>clock_timestamp() FOR UPDATE",
      [shard, owner, epoch],
    );
    if (!rowCount)
      throw Object.assign(Error("만료된 Worker 임대"), { code: 409 });
  }
}
function apply(db, changes) {
  const map = new Map(changes.devices.map((d) => [d.id, d]));
  for (const d of db.devices) {
    const row = map.get(d.id);
    if (!row) continue;
    d.generation = row.generation;
    d.running = row.running;
    d.commands = row.commands;
    d.versions.push(...row.versions.slice(d.versions.length));
  }
  db.audit.unshift(...changes.audit);
}
export function distributed(sql) {
  let gateway;
  const workers = pool("worker"),
    apis = pool("api");
  return {
    listen(port, internal, cb) {
      gateway = net.createServer({ pauseOnConnect: true }, (socket) => {
        try {
          apis.select().send({ http: internal }, socket, (err) => {
            if (err) socket.destroy();
          });
        } catch {
          socket.destroy();
        }
      });
      const ready = () => {
        try {
          apis.select();
        } catch {
          return setTimeout(ready, 30);
        }
        gateway.listen(port, "127.0.0.1", cb);
      };
      ready();
    },
    close() {
      gateway?.close();
      workers.close();
      apis.close();
    },
    async request(db, route, user, input, res, pid) {
      const api = apis.select(pid);
      const devices =
        input.group && route === "/command"
          ? db.devices
          : db.devices.filter((d) => d.id === input.id);
      const change = await api.call({
        route,
        user,
        input,
        db: {
          devices,
          audit: [],
          teams: db.teams,
          catalog: db.catalog.filter(x=>x.kind==="operator-policy"),
          library: route === "/queue" ? db.library : [],
        },
      });
      apply(db, change);
      res.setHeader("X-Flow-API", String(api.pid));
      return change.result;
    },
    async advance(db, reports, now) {
      const groups = [[], []];
      for (const d of db.devices)
        if (needsWork(d, reports.get(d.id), now))
          groups[parseInt(hash(d.id)[0], 16) % 2].push(d);
      const changes = await Promise.all(
        groups.map(async (devices, shard) => {
          if (!devices.length) return;
          const worker = workers.select(),
            owner = token();
          const {
            rows: [lease],
          } = await sql.query(
            `INSERT INTO queue_leases(shard,owner,epoch,expires) VALUES($1,$2,1,clock_timestamp()+interval '8 seconds')
 ON CONFLICT(shard) DO UPDATE SET owner=excluded.owner,epoch=queue_leases.epoch+1,expires=excluded.expires WHERE queue_leases.expires<=clock_timestamp() RETURNING shard,owner,epoch`,
            [shard, owner],
          );
          if (!lease) return;
          const change = await worker.call({
            route: "tick",
            db: { devices, teams: db.teams, library: db.library, audit: [] },
            reports: new Map(devices.map((d) => [d.id, reports.get(d.id)])),
            now,
          });
          return { change, lease };
        }),
      );
      const leases = [];
      for (const entry of changes)
        if (entry) {
          apply(db, entry.change);
          leases.push(entry.lease);
        }
      return leases.length
        ? async () => {
            await fence(sql, leases);
            for (const { shard } of leases)
              await sql.query(
                "UPDATE queue_leases SET expires=clock_timestamp() WHERE shard=$1",
                [shard],
              );
          }
        : null;
    },
  };
}
