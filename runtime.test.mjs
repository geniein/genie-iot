import { chromium } from "playwright-core";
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
  "M7 Docker 런타임 격리, 배포, 복원, 재시작",
  { timeout: 115000 },
  async (t) => {
    const env = {
      ...process.env,
      STATE: fs.mkdtempSync(".state-test-"),
      PORT: "43112",
    };
    let server, admin;
    const names = [];
    const docker = (...args) =>
      execFileSync("docker", args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    const startServer = async () => {
      server = spawn(process.execPath, ["server.mjs"], {
        env,
        stdio: ["ignore", "pipe", "inherit"],
      });
      admin = await testAdmin(server, env);
    };
    t.after(async () => {
      await stop(server);
      await wait(1800);
      for (const name of names) {
        try {
          docker("rm", "-f", name);
        } catch {}
        try {
          docker("volume", "rm", name + "-data");
        } catch {}
      }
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
    const call = async (route, data = {}, code = 200) => {
      const r = await fetch("http://127.0.0.1:43112/" + route, {
        method: "POST",
        headers: { authorization: "Bearer " + admin },
        body: JSON.stringify(data),
      });
      assert.equal(r.status, code, await r.clone().text());
      return r.json();
    };
    const ids = [];
    const healthPath = "/health";
    function flow(value) {
      return [
        { id: "a", type: "tab", label: "Health" },
        {
          id: "b",
          z: "a",
          type: "http in",
          method: "get",
          url: healthPath,
          wires: [["c"]],
        },
        {
          id: "c",
          z: "a",
          type: "function",
          outputs: 1,
          func:
            "msg.payload='" +
            value +
            "';msg.statusCode=msg.payload==='candidate' && env.get('FLOW_TEST')==='bad'?503:200;return msg;",
          wires: [["d"]],
        },
        { id: "d", z: "a", type: "http response", wires: [] },
      ];
    }
    const list = () => call("devices");
    for (let i = 0; i < 3; i++) {
      const { id } = await call("register", {
        name: "Runtime " + i,
        port: 41895 + i,
        runtime: "docker",
        size: "medium",
      });
      ids.push(id);
    }
    const identify = async () => {
      const dirs = fs
        .readdirSync(env.STATE)
        .filter((x) => /^[a-f0-9]{16}$/.test(x));
      for (const dir of dirs) {
        const name =
          "fp-red-" + hash(path.resolve(env.STATE, dir)).slice(0, 24);
        if (!names.includes(name)) names.push(name);
      }
      return names.length === 3;
    };
    await eventually(identify);
    await eventually(async () => {
      const ds = await list();
      if (ds.some((d) => d.failure && d.applied === d.generation))
        throw Error(
          JSON.stringify(
            ds.map((d) => [d.status, d.failure, d.logs?.slice(-4)]),
          ),
        );
      return ds.every((d) => d.status === "실행 중");
    }, 30000);
    for (const id of ids)
      await call("command", {
        id,
        action: "deploy",
        healthPath,
        flows: flow("ok"),
      });
    const healthy = async () => {
      const ds = await list();
      if (ds.some((d) => d.failure && d.applied === d.generation))
        throw Error(
          JSON.stringify(
            ds.map((d) => [d.status, d.failure, d.logs?.slice(-4)]),
          ),
        );
      return ds.every(
        (d) =>
          d.versions.at(-1).outcome === "success" &&
          d.online &&
          d.status === "실행 중" &&
          d.applied === d.generation,
      );
    };
    await eventually(healthy, 30000);
    await eventually(
      async () => (await list()).every((d) => d.runtimeStats?.pids > 0),
      25000,
    );
    for (const name of names) {
      const info = JSON.parse(docker("inspect", name))[0];
      assert.equal(info.HostConfig.NetworkMode, "none");
      assert.equal(info.HostConfig.NanoCpus, 1e9);
      assert.equal(info.HostConfig.Memory, 1024 ** 3);
      assert.equal(info.HostConfig.PidsLimit, 128);
      assert.equal(info.Config.User, "1000:1000");
      assert.ok(info.HostConfig.ReadonlyRootfs);
      assert.equal(
        info.Mounts.find((m) => m.Destination === "/data").Name,
        name + "-data",
      );
      assert.ok(!info.Config.Env.some((e) => e.startsWith("DEVICE_TOKEN")));
    }
    docker("exec", names[0], "touch", "/data/persist");
    assert.throws(() =>
      docker("exec", names[1], "test", "-e", "/data/persist"),
    );
    for (let port = 41895; port <= 41897; port++)
      assert.equal(
        await (await fetch("http://127.0.0.1:" + port + healthPath)).text(),
        "ok",
      );
    const id = ids[0];
    await call("command", {
      id,
      action: "deploy",
      healthPath,
      flows: flow("bad").map((n) =>
        n.type === "function"
          ? { ...n, func: "msg.statusCode=503;msg.payload='bad';return msg;" }
          : n,
      ),
    });
    await eventually(
      async () => (await list())[0].versions.at(-1).outcome === "rollback",
      30000,
    );
    assert.equal(
      await (await fetch("http://127.0.0.1:41895/health")).text(),
      "ok",
    );
    await call("restore", {
      id,
      version: 1,
      expected: (await list())[0].generation,
    });
    await eventually(healthy);
    const { password } = await call("editor", { id, enabled: true });
    await eventually(healthy);
    await wait(1200);
    const ticket = await call("editor-ticket", { id });
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(20000);
      let frames = 0;
      page.on("websocket", (ws) => ws.on("framereceived", () => frames++));
      page.on("response", (r) => {
        if (r.status() >= 400)
          console.log("editor", r.status(), new URL(r.url()).pathname);
      });
      await page.goto(ticket.url);
      assert.equal((await fetch(ticket.url)).status, 403);
      await page.locator("input[type=password]:visible").waitFor();
      await page.locator("input[type=text]:visible").first().fill("admin");
      await page.locator("input[type=password]:visible").fill(password);
      await page.locator("input[type=password]:visible").press("Enter");
      await page.locator("#red-ui-workspace").waitFor();
      await wait(1500);
      assert.ok(frames > 0, "editor socket frames");
    } finally {
      await browser.close();
    }
    await call("editor", { id, enabled: false });
    await eventually(healthy);
    await call("command", { id, action: "stop" });
    await eventually(async () => (await list())[0].status === "중지됨");
    await call("command", { id, action: "start" });
    await eventually(healthy);
    await stop(server);
    await wait(2200);
    await startServer();
    await eventually(healthy, 30000);
    await eventually(
      async () => (await list()).every((d) => d.runtimeStats?.pids > 0),
      25000,
    );
    docker("exec", names[0], "test", "-e", "/data/persist");
  },
);
