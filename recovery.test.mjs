import { testAdmin } from "./test-admin.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { connect } from "./storage.mjs";
import { hash } from "./fleet.mjs";
const observation = Number(process.env.M70_OBSERVE_SECONDS || 0);
assert.ok(
  Number.isSafeInteger(observation) &&
    observation >= 0 &&
    observation <= 604800,
);
const binary = "agent/target/debug/flow-agent";
async function eventually(check, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await wait(300);
  }
  assert.fail(
    "시간 내 예상 상태에 도달하지 못했습니다. " +
      check.toString().slice(0, 130),
  );
}
async function stop(p, signal = "SIGTERM") {
  if (p && p.exitCode === null && p.signalCode === null) {
    p.kill(signal);
    await once(p, "exit");
  }
}
test(
  "M3 통신 단절, 오프라인 복원, 중지 유지, 중복 차단, 강제 종료와 복귀",
  { timeout: 115000 + observation * 1000 },
  async (t) => {
    const env = {
      ...process.env,
      STATE: fs.mkdtempSync(".state-test-"),
      PORT: "43108",
      RED_PORT: "41888",
      FLOW_LOCAL_PORT: "41889",
    };
    const red = "http://127.0.0.1:41888/check";
    let server, admin, agent;
    const startServer = async () => {
      server = spawn(process.execPath, ["server.mjs"], {
        env,
        stdio: ["ignore", "pipe", "inherit"],
      });
      admin = await testAdmin(server, env);
    };
    t.after(async () => {
      await stop(agent);
      await stop(server);
      const sql = await connect();
      await sql.query(
        "DROP SCHEMA IF EXISTS flow_" +
          hash(path.resolve(env.STATE)).slice(0, 20) +
          " CASCADE",
      );
      await sql.end();
      fs.rmSync(env.STATE, { recursive: true, force: true });
    });
    await startServer();
    const call = async (route, data = {}) => {
      const r = await fetch("http://127.0.0.1:43108/" + route, {
        method: "POST",
        headers: { authorization: "Bearer " + admin },
        body: JSON.stringify(data),
      });
      assert.equal(r.status, 200);
      return r.json();
    };
    const { id, secret } = await call("register", { name: "M3 local" });
    const file = path.resolve(env.STATE, "token");
    fs.writeFileSync(file, secret, { mode: 0o600 });
    const startAgent = () =>
      spawn(binary, [], {
        env: { ...env, DEVICE_TOKEN_FILE: file },
        stdio: ["ignore", "ignore", "pipe"],
      });
    const status = async () => (await call("devices"))[0];
    const response = async () => {
      try {
        return await (
          await fetch(red, { signal: AbortSignal.timeout(900) })
        ).text();
      } catch {
        return null;
      }
    };
    const cmd = (action) => call("command", { id, action });
    const deploy = (label) =>
      call("command", {
        id,
        action: "deploy",
        flows: [
          { type: "tab", id: "a", label },
          {
            type: "http in",
            id: "b",
            z: "a",
            url: "/check",
            method: "get",
            wires: [["c", "journal"]],
          },
          {
            type: "change",
            id: "c",
            z: "a",
            rules: [
              { t: "set", p: "payload", pt: "msg", to: label, tot: "str" },
            ],
            wires: [["d"]],
          },
          {
            type: "function",
            id: "journal",
            z: "a",
            func: 'if(msg.req.query.offline) node.warn("offline-check-37"); return null;',
            outputs: 0,
            wires: [],
          },
          { type: "http response", id: "d", z: "a", wires: [] },
        ],
      });
    await deploy("v1");
    agent = startAgent();
    await eventually(async () => (await status()).current === 1);
    assert.equal(await response(), "v1");
    const duplicate = startAgent();
    assert.notEqual((await once(duplicate, "exit"))[0], 0);
    assert.equal(await response(), "v1");
    await stop(server);
    await stop(agent, "SIGKILL");
    await eventually(async () => (await response()) === null);
    agent = startAgent();
    await eventually(async () => (await response()) === "v1");
    for (let n = 0; n < 2; n++)
      assert.equal(await (await fetch(red + "?offline=1")).text(), "v1");
    await wait(1800);
    // The Agent can also own a local diagnostics process. Only stop the
    // child that owns the test runtime's listening port.
    function crashRuntime() {
      const children = execFileSync("pgrep", ["-P", String(agent.pid)], {
        encoding: "utf8",
      })
        .trim()
        .split(/\s+/);
      const pid = Number(
        execFileSync(
          "lsof",
          [
            "-nP",
            "-a",
            "-p",
            children.join(","),
            "-iTCP:" + env.RED_PORT,
            "-sTCP:LISTEN",
            "-t",
          ],
          { encoding: "utf8" },
        ).trim(),
      );
      assert.ok(
        Number.isInteger(pid) && pid > 1 && children.includes(String(pid)),
      );
      process.kill(pid, "SIGKILL");
    }
    assert.ok(
      (await fetch("http://127.0.0.1:" + env.FLOW_LOCAL_PORT + "/status")).ok,
    );
    crashRuntime();
    await eventually(async () => (await response()) === null);
    await eventually(async () => (await response()) === "v1");
    await startServer();
    await eventually(async () => {
      const d = await status();
      return (
        d.online &&
        d.current === 1 &&
        d.restarts === 1 &&
        d.recovered &&
        d.reconnects > 0
      );
    }, 42000);
    const checkLogs = async () =>
      (await call("logs", { id, q: "offline-check-37", level: "warn" })).rows;
    await eventually(async () => (await checkLogs()).length === 2);
    await deploy("v2");
    await eventually(async () => (await response()) === "v2");
    await cmd("stop");
    await eventually(async () => (await status()).status === "중지됨");
    await stop(server);
    await stop(agent);
    agent = startAgent();
    await wait(6200);
    assert.equal(await response(), null);
    assert.equal(agent.exitCode, null);
    await startServer();
    await eventually(async () => (await status()).status === "중지됨", 42000);
    assert.equal((await checkLogs()).length, 2);
    await cmd("start");
    await eventually(async () => (await response()) === "v2");
    if (observation) {
      await eventually(async () => {
        const d = await status();
        return d.online && d.applied === d.generation && d.status === "실행 중";
      });
      const initial = await status();
      const started = performance.now();
      let peak = 0,
        checks = 0;
      for (;;) {
        assert.equal(await response(), "v2");
        const d = await status();
        assert.equal(d.online, true);
        assert.equal(d.runtimePid, initial.runtimePid);
        assert.equal(d.applied, initial.generation);
        assert.ok(!d.stateError && !d.failure && !d.logWriteError);
        peak = Math.max(peak, d.processBytes || 0);
        checks++;
        const left = observation * 1000 - (performance.now() - started);
        if (left <= 0) break;
        await wait(Math.min(5000, left));
      }
      assert.equal((await checkLogs()).length, 2);
      t.diagnostic(
        "M70 " +
          observation +
          "초 HTTP·상태 확인 " +
          checks +
          "회, 프로세스 메모리 최대 " +
          Math.round(peak / 1048576) +
          " MiB",
      );
    }
    if (process.env.M70_BROWSER === "1") {
      await eventually(async () => (await status()).status === "실행 중");
      for (let i = 0; i < 4; i++) {
        crashRuntime();
        await eventually(async () => (await response()) === null);
        if (i < 3) await eventually(async () => (await response()) === "v2");
      }
      await eventually(async () =>
        (await status()).failure?.includes("재시작 한도"),
      );
      await stop(agent);
      agent = startAgent();
      await eventually(async () => {
        const d = await status();
        return (
          d.online &&
          d.agentUptime >= 3 &&
          d.agentUptime < 15 &&
          d.failure?.includes("재시작 한도")
        );
      });
      assert.equal(await response(), null);
      await cmd("restart");
      await eventually(async () => (await response()) === "v2");
      t.diagnostic(
        "M72 반복 종료 격리, Agent 재기동 후 격리 유지 및 수동 복구",
      );
    }
  },
);
