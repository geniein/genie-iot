import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fork } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import mqtt from "mqtt";
import { lab } from "./env.mjs";
import { hash, token } from "../fleet.mjs";
import { connect } from "../storage.mjs";
import { testAdmin } from "../test-admin.mjs";
import { fence } from "../cluster.mjs";
import { tlsFixture } from "../tls-fixture.mjs";
async function until(fn, ms = 15000) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (await fn()) return;
    await wait(60);
  }
  assert.fail(fn.toString());
}
test(
  "M16 distributed command and worker recovery, shared sessions and MQTT reconnect",
  { timeout: 200000 },
  async (t) => {
    const dir = fs.mkdtempSync(".state-test-cluster-");
    const env = {
      ...lab(),
      STATE: dir,
      PORT: "43196",
      FLOW_CLUSTER: "1",
      ...tlsFixture(dir),
      MQTT_TLS_PORT: "47196",
      EDITOR_TLS_PORT: "49196",
    };
    process.env.DATABASE_URL = env.DATABASE_URL;
    const sql = await connect(),
      schema = "flow_" + hash(path.resolve(dir)).slice(0, 20);
    const role = { api: [], worker: [] },
      clients = [],
      seen = new Map(),
      admin = token();
    const keys = Array.from({ length: 100 }, () => token());
    const devices = keys.map((key, i) => ({
      id: "d" + i,
      key: hash(key),
      name: "fault" + i,
      running: true,
      generation: 1,
      versions: [],
    }));
    fs.writeFileSync(dir + "/db.json", JSON.stringify({ admin, devices }));
    const server = fork("./ha.mjs", [], {
      env,
      stdio: ["ignore", "pipe", "inherit", "ipc"],
    });
    server.on("message", (msg) => {
      if (msg.role) role[msg.role].push(msg.pid);
      else Object.assign(role, msg);
    });
    t.after(async () => {
      for (const { c, timer } of clients) {
        clearInterval(timer);
        c.end(true);
      }
      if (server.exitCode === null) {
        server.kill();
        await once(server, "exit");
      }
      await sql.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
      await sql.end();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    assert.equal(await testAdmin(server, env), admin);
    await sql.query("SET search_path TO " + schema);
    let key = admin;
    async function request(route, data = {}, code = 200) {
      const res = await fetch("http://127.0.0.1:" + env.PORT + "/" + route, {
        method: "POST",
        headers: { connection: "close", authorization: "Bearer " + key },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(4000),
      });
      if (code) assert.equal(res.status, code);
      return {
        body: await res.json(),
        api: Number(res.headers.get("x-flow-api")),
        status: res.status,
      };
    }
    const { ticket } = (await request("admin-ticket")).body;
    key = (await request("exchange", { ticket })).body.secret;
    await until(
      () => role.api.length >= 2 && role.worker.length >= 2 && role.broker,
    );
    const id = "d0",
      team = "기본 팀";
    const conflict = await Promise.all(
      ["stop", "start"].map((action) =>
        request(
          "command",
          { id, expected: { [id]: 1 }, action, requestId: token() },
          0,
        ),
      ),
    );
    assert.deepEqual(conflict.map((r) => r.status).sort(), [200, 409]);
    assert.equal(new Set(conflict.map((r) => r.api)).size, 2);
    for (let i = 0; i < 10; i++) {
      const { api } = await request("devices");
      assert.ok(role.api.includes(api));
      const n = role.api.length,
        at = performance.now();
      process.kill(api, "SIGKILL");
      const command = {
        id,
        action: "restart",
        expected: { [id]: 2 + i },
        requestId: token(),
      };
      await until(async () => {
        try {
          return (await request("command", command)).body.count === 1;
        } catch {
          return false;
        }
      });
      const elapsed = Math.round(performance.now() - at);
      t.diagnostic(JSON.stringify({ api: i, elapsed }));
      assert.ok(elapsed < 5000);
      await until(() => role.api.length > n);
    }
    const ca = fs.readFileSync(env.MQTT_CA);
    for (const [i, password] of keys.entries()) {
      const topic = hash(password).slice(0, 22);
      const c = mqtt.connect("mqtts://127.0.0.1:47196", {
        ca,
        username: "device",
        password,
        clientId: topic,
        resubscribe: false,
        reconnectPeriod: 1000,
      });
      let gen = i ? 1 : 12,
        running = true,
        seq = 0;
      const publish = () => {
        if (c.connected)
          c.publish(
            topic + "/report",
            JSON.stringify({
              seq: ++seq,
              report: {
                current: 0,
                generation: gen,
                status: running ? "실행 중" : "중지됨",
              },
            }),
          );
      };
      c.on("error", () => {});
      c.on("connect", () => c.subscribe(topic + "/desired", publish));
      c.on("message", (_, data) => {
        const msg = JSON.parse(data);
        gen = msg.generation;
        running = msg.running;
        seen.set(i, performance.now());
      });
      clients.push({ c, timer: setInterval(publish, 1100) });
    }
    await until(() => seen.size === keys.length);
    for (let i = 0; i < 10; i++) {
      const old = role.broker,
        start = performance.now();
      process.kill(old, "SIGKILL");
      await until(() => role.broker !== old);
      const switched = performance.now();
      const count = () =>
        Array.from(seen.values()).filter((x) => x > switched).length;
      await until(() => count() >= 99);
      const p99 = Math.round(performance.now() - start);
      await until(() => count() === 100);
      t.diagnostic(
        JSON.stringify({
          broker: i,
          p99,
          all: Math.round(performance.now() - start),
        }),
      );
      assert.ok(p99 < 10000);
      await wait(1100);
    }
    const steps = [{ action: "stop" }, { action: "start" }];
    const workers = role.worker.slice(-2);
    for (const pid of workers) process.kill(pid, "SIGSTOP");
    try {
      await request("queue", {
        id,
        team,
        action: "enqueue",
        expected: 12,
        steps,
      });
      await until(
        async () =>
          +(
            await sql.query(
              "select count(*) from queue_leases where expires>clock_timestamp()",
            )
          ).rows[0].count > 0,
      );
    } finally {
      for (const pid of workers)
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
    }
    await until(
      async () =>
        (await request("queue", { id, team, action: "list" })).body.entries[0]
          .status === "success",
      30000,
    );
    const entries = (await request("queue", { id, team, action: "list" })).body
      .entries;
    assert.deepEqual(
      entries.slice(0, 2).map((x) => [x.generation, x.status, x.attempts]),
      [
        [14, "success", 1],
        [13, "success", 1],
      ],
    );
    const {
      rows: [expired],
    } = await sql.query("select * from queue_leases limit 1");
    await assert.rejects(fence(sql, [expired]), { code: 409 });
    const old = role.leader;
    process.kill(old, "SIGKILL");
    await until(() => role.leader !== old);
    assert.equal(
      (await request("devices")).body.find((d) => d.id === id).generation,
      14,
    );
    await request("logout");
    await request("devices", {}, 401);
  },
);
