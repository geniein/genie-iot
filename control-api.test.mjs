import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";

import { testAdmin } from "./test-admin.mjs";
import { hash } from "./fleet.mjs";
import { connect } from "./storage.mjs";
test("M67 프로젝트별 제어 API, 멱등성, 웹훅 재전송", async (t) => {
  const dir = fs.mkdtempSync(".state-test-admin-"),
    schema = "flow_" + hash(path.resolve(dir)).slice(0, 20);
  const env = {
    ...process.env,
    PORT: "43567",
    STATE: dir,
  };
  const team = "기본 팀",
    base = "http://127.0.0.1:" + env.PORT + "/";
  let server, admin, agent;
  const sql = await connect();
  const start = async () => {
    server = spawn(process.execPath, ["server.mjs"], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    admin = await testAdmin(server, env);
  };
  const stop = async () => {
    if (server?.exitCode === null && !server.signalCode) {
      server.kill();
      await once(server, "exit");
    }
  };
  t.after(async () => {
    if (agent?.exitCode === null) {
      agent.kill();
      await once(agent, "exit");
    }
    await stop();
    await sql.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    await sql.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const post = async (route, body = {}, code = 200, key = admin) => {
    const res = await fetch(base + route, {
      method: "POST",
      headers: { authorization: "Bearer " + key },
      body: JSON.stringify({ team, ...body }),
    });
    const json = await res.json();
    assert.equal(res.status, code, route + " " + json.error);
    return json;
  };
  const events = [];
  const sink = http.createServer(async (req, res) => {
    let data = "";
    for await (const part of req) data += part;
    events.push(JSON.parse(data));
    res.writeHead(events.length === 1 ? 503 : 200);
    res.end();
  });
  sink.listen(0, "127.0.0.1");
  await once(sink, "listening");
  t.after(() => sink.close());
  env.FLOW_ALERT_FILE = dir + "/hooks.json";
  fs.writeFileSync(
    env.FLOW_ALERT_FILE,
    JSON.stringify([
      {
        team,
        id: "local",
        type: "webhook",
        commands: true,
        minimum: "warning",
        delayMinutes: 0,
        url: "http://127.0.0.1:" + sink.address().port,
      },
    ]),
  );
  await start();
  const app = "plant";
  await post("project", { name: app });
  const { id, secret } = await post("register", { name: "edge", app });
  agent = spawn("agent/target/debug/flow-agent", [], {
    env: { ...env, RED_PORT: "41667", DEVICE_TOKEN: secret },
    stdio: "inherit",
  });
  async function applied(n) {
    for (let i = 0; i < 100; i++) {
      const d = (await post("devices")).find((x) => x.id === id);
      if (d.online && d.applied === n && !d.failure) return d;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw Error("적용 대기 초과 " + n);
  }
  const other = await post("register", { name: "other" });
  const snap = await post("snapshot", {
    id,
    name: "v1",
    healthPath: "/ready",
    flows: [
      { type: "tab", id: "t", label: "service" },
      {
        type: "http in",
        z: "t",
        id: "i",
        method: "get",
        url: "/ready",
        wires: [["r"]],
      },
      { type: "http response", z: "t", id: "r", statusCode: "200", wires: [] },
    ],
  });
  const issue = (extra = {}) =>
    post("api-keys", { name: "test", action: "issue", app, days: 7, ...extra });
  const reader = await issue(),
    control = await issue({ control: true }),
    deploy = await issue({ deploy: true });
  const command = async (key, body, code, target = id) => {
    const response = await fetch(
      base + "api/v1/devices/" + target + "/commands",
      {
        method: "POST",
        headers: { authorization: "Bearer " + key.secret },
        body: JSON.stringify(body),
      },
    );
    const result = await response.json();
    assert.equal(response.status, code, result.error);
    return result;
  };
  const snapshots = await fetch(base + "api/v1/snapshots", {
    headers: { authorization: "Bearer " + deploy.secret },
  });
  assert.deepEqual(
    (await snapshots.json()).map((x) => x.id),
    [snap.id],
  );
  let generation = (await post("devices")).find((x) => x.id === id).generation;
  const stopCmd = {
    requestId: "unique-request-001",
    generation,
    action: "stop",
  };
  await command(reader, stopCmd, 403);
  await command(control, stopCmd, 404, other.id);
  await command(control, { ...stopCmd, group: "all" }, 400);
  await command(deploy, stopCmd, 403);
  const flags = {
    blockDeploy: false,
    blockControl: true,
    blockPipeline: false,
    blockEditor: false,
    approval: false,
  };
  await post("operator-policy", flags);
  await command(control, stopCmd, 403);
  await post("operator-policy", { ...flags, blockControl: false });
  const accepted = await command(control, stopCmd, 202);
  assert.deepEqual(await command(control, stopCmd, 202), accepted);
  await command(control, { ...stopCmd, requestId: "unique-request-002" }, 409);
  let recorded = false;
  for (let i = 0; i < 30 && !recorded; i++) {
    const res = await sql.query(
      "select attempts from " + schema + ".command_hooks where batch=$1",
      [accepted.batch],
    );
    recorded = res.rows[0]?.attempts === 1;
    if (!recorded) await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(recorded, "실패 횟수 저장");
  for (let i = 0; i < 60 && events.length < 2; i++)
    await new Promise((r) => setTimeout(r, 200));
  assert.equal(events.length, 2);
  assert.equal(events[0].batch, accepted.batch);
  assert.deepEqual(events[0], events[1]);
  assert.ok(!JSON.stringify(events).includes(control.secret));
  await applied(generation + 1);
  for (const action of ["start", "restart", "deploy"]) {
    const body = {
      action,
      generation: ++generation,
      requestId: "unique-request-" + action,
    };
    if (action === "deploy") body.snapshot = snap.id;
    await command(action === "deploy" ? deploy : control, body, 202);
    await applied(generation + 1);
  }
  assert.equal((await fetch("http://127.0.0.1:41667/ready")).status, 200);
  await post("api-keys", { action: "revoke", id: control.id });
  await command(control, stopCmd, 401);
});
