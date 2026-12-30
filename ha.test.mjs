import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";
import { testAdmin } from "./test-admin.mjs";
import { connect } from "./storage.mjs";
import { hash } from "./fleet.mjs";
async function stop(p) {
  if (p?.exitCode === null) {
    p.kill();
    await once(p, "exit");
  }
}
test("M15 서버 및 브로커 장애 전환", { timeout: 170000 }, async (t) => {
  const env = {
    ...process.env,
    PORT: "43295",
    STATE: fs.mkdtempSync(".state-test-"),
  };
  let server = spawn(process.execPath, ["ha.mjs"], {
      env,
      stdio: ["ignore", "pipe", "inherit", "ipc"],
    }),
    agent;
  const roles = {};
  server.on("message", (msg) => Object.assign(roles, msg));
  t.after(async () => {
    await stop(agent);
    await stop(server);
    const sql = await connect();
    const schema = "flow_" + hash(path.resolve(env.STATE)).slice(0, 20);
    await sql.query("drop schema " + schema + " cascade");
    await sql.end();
    fs.rmSync(env.STATE, { force: true, recursive: true });
  });
  let admin = await testAdmin(server, env);
  async function call(route, data = {}, code = 200, key = admin) {
    const res = await fetch("http://127.0.0.1:" + env.PORT + "/" + route, {
      method: "POST",
      headers: { authorization: "Bearer " + key },
      body: JSON.stringify(data),
    });
    const value = await res.json();
    assert.equal(res.status, code, route + " " + (value.error || ""));
    return value;
  }
  const get = async (id) => (await call("devices")).find((d) => d.id === id);
  const until = async (id, check) => {
    let d;
    for (let i = 0; i < 100; i++) {
      d = await get(id);
      if (check(d)) return d;
      await wait(400);
    }
    assert.fail(
      [d.status, d.failure, d.generation, d.applied, d.runtimeSize].join(" "),
    );
  };
  const ready = (d) =>
    d.online &&
    d.status === "실행 중" &&
    d.generation === d.applied &&
    !d.failure;
  const { id, secret } = await call("register", { name: "ha" });
  agent = spawn("agent/target/debug/flow-agent", [], {
    env: { ...env, RED_PORT: "41931", DEVICE_TOKEN: secret },
    stdio: "inherit",
  });
  const initial = await until(id, ready);
  assert.equal(initial.transport, "MQTT");
  const { broker, leader } = roles;
  assert.ok(broker && leader);
  async function changed(fn) {
    for (let i = 0; i < 150; i++) {
      if (fn()) return;
      await wait(100);
    }
    assert.fail(JSON.stringify(roles));
  }
  process.kill(broker, "SIGKILL");
  await changed(() => roles.broker !== broker);
  await call("queue", {
    id,
    team: "기본 팀",
    action: "enqueue",
    expected: initial.generation,
    steps: [{ action: "stop" }, { action: "start" }],
  });
  await until(id, (d) => d.generation === initial.generation + 1);
  process.kill(leader, "SIGKILL");
  await changed(() => roles.leader !== leader && roles.owner === roles.leader);
  const result = await until(
    id,
    (d) => ready(d) && d.generation === initial.generation + 2,
  );
  assert.equal(result.transport, "MQTT");
  await until(id, (d) => d.commandSummary?.depth === 0);
  const { entries } = await call("queue", {
    action: "list",
    team: "기본 팀",
    id,
  });
  assert.deepEqual(
    entries.map((x) => x.status),
    ["success", "success"],
  );
});
