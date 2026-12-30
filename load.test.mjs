import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { connect } from "./storage.mjs";
import { hash, token } from "./fleet.mjs";
import { testAdmin } from "./test-admin.mjs";

test(
  "M14 모의 장치 500대 그룹 배포 및 응답 검증",
  { timeout: 120000 },
  async (t) => {
    const env = {
      ...process.env,
      STATE: fs.mkdtempSync(".state-test-"),
      PORT: "43296",
    };
    const base = "http://127.0.0.1:43296/";
    let admin = token(),
      server;
    const secret = token(),
      privateValue = token(),
      flows = [{ id: "a", type: "tab", label: "check" }];
    const keys = Array.from({ length: 500 }, (_, i) => (i ? token() : secret));
    const devices = Array.from({ length: 500 }, (_, i) => ({
      id: "d" + i,
      key: hash(keys[i]),
      name: "Agent " + i,
      env: { FLOW_KEY: privateValue },
      versions: [{ flows, env: { FLOW_KEY: privateValue } }],
      generation: 2,
      running: true,
    }));
    fs.writeFileSync(
      env.STATE + "/db.json",
      JSON.stringify({ admin, devices }),
    );
    async function start() {
      server = spawn(process.execPath, ["server.mjs"], {
        env,
        stdio: ["ignore", "pipe", "inherit"],
      });
      return testAdmin(server, env);
    }
    async function stop() {
      if (server?.exitCode === null) {
        server.kill();
        await once(server, "exit");
      }
    }
    t.after(async () => {
      await stop();
      const sql = await connect();
      await sql.query(
        "DROP SCHEMA IF EXISTS flow_" +
          hash(path.resolve(env.STATE)).slice(0, 20) +
          " CASCADE",
      );
      await sql.end();
      fs.rmSync(env.STATE, { recursive: true, force: true });
    });
    assert.equal(await start(), admin);
    async function post(route, data = {}, key = admin, code = 200) {
      const r = await fetch(base + route, {
        method: "POST",
        headers: { authorization: "Bearer " + key },
        body: JSON.stringify(data),
      });
      assert.equal(r.status, code, route);
      if (route === "overview" && code === 200 && !data.revision)
        assert.equal(r.headers.get("content-encoding"), "gzip");
      return r.json();
    }
    const before = Date.now();
    const group = await post("command", {
      id: "d0",
      group: "개발",
      ids: devices.map((x) => x.id),
      action: "deploy",
      expected: Object.fromEntries(devices.map((x) => [x.id, 2])),
      flows: [{ type: "tab", id: "rollout", label: "M14" }],
    });
    assert.equal(group.count, 500);
    const queued = Date.now();
    const timings = [];
    async function burst(ack) {
      for (let i = 0; i < 500; i += 50)
        await Promise.all(
          keys.slice(i, i + 50).map(async (key) => {
            const at = Date.now();
            const cmd = await post(
              "sync",
              {
                report: {
                  current: ack ? 2 : 1,
                  generation: ack ? 3 : 2,
                  status: "실행 중",
                },
              },
              key,
            );
            assert.equal(cmd.generation, 3);
            if (!ack) assert.equal(cmd.flows[0].id, "rollout");
            timings.push(Date.now() - at);
          }),
        );
    }
    await burst(false);
    await burst(true);
    let success = 0;
    for (let i = 0; i < 100; i++) {
      const rows = await post("devices");
      success = rows.filter(
        (x) =>
          x.versions.at(-1)?.batch === group.batch &&
          x.versions.at(-1).outcome === "success",
      ).length;
      if (success === 500) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.equal(success, 500);
    timings.sort((a, b) => a - b);
    t.diagnostic(
      JSON.stringify({
        devices: 500,
        concurrency: 50,
        requests: timings.length,
        queuedMs: queued - before,
        elapsedMs: Date.now() - before,
        p95Ms: timings[949],
        success,
      }),
    );
    await stop();
    await start();
    assert.equal(
      (await post("devices")).filter(
        (x) => x.versions.at(-1)?.outcome === "success",
      ).length,
      500,
    );
  },
);
