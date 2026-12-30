import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { testAdmin } from "./test-admin.mjs";
import { execute, hash } from "./fleet.mjs";
import { connect } from "./storage.mjs";
test("M62 두 Node-RED 호스팅 인스턴스 전환 및 복귀", async (t) => {
  const dir = fs.mkdtempSync(".state-test-admin-"),
    schema = "flow_" + hash(path.resolve(dir)).slice(0, 20);
  const env = {
    ...process.env,
    PORT: "43564",
    STATE: dir,
  };
  const team = "기본 팀",
    base = "http://127.0.0.1:" + env.PORT + "/";
  let server, admin, browser;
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
    await browser?.close();
    await stop();
    await sql.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    await sql.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await start();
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
  const config = { port: 41643, path: "/data" };
  for (const [name, port] of [
    ["blue", 41641],
    ["green", 41642],
  ]) {
    const { id } = await post("register", { name, port });
    config[name] = id;
    await post("command", {
      id,
      action: "deploy",
      healthPath: "/data",
      flows: [
        { type: "tab", id: "t", label: "HTTP" },
        {
          type: "http in",
          id: "i",
          z: "t",
          method: "get",
          url: "/data",
          wires: [["x"]],
        },
        {
          type: "template",
          id: "x",
          z: "t",
          field: "payload",
          fieldType: "msg",
          template: name,
          wires: [["r"]],
        },
        {
          type: "http response",
          id: "r",
          z: "t",
          statusCode: "200",
          wires: [],
        },
      ],
    });
  }
  await stop();
  env.FLOW_TRAFFIC = JSON.stringify(config);
  await start();
  async function until(fn) {
    for (let i = 0; i < 70; i++) {
      const state = await post("traffic", { action: "status" });
      if (fn(state)) return state;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw Error("전환 상태 대기 초과");
  }
  const read = async () =>
    await (await fetch("http://127.0.0.1:41643/data")).text();
  await until((s) => s.slots.every((row) => row.ready));
  assert.equal(await read(), "blue");
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 970 },
  });
  page.setDefaultTimeout(8000);
  await page.goto(base + "#" + admin);
  await page.locator("nav").getByText("플랫폼 관리").click();
  await page.getByRole("button", { name: "우선 전환", exact: true }).click();
  await page.locator("[data-confirm]").click();
  await until((s) => s.active === config.green);
  assert.equal(await read(), "green");
  await page.screenshot({ path: "recordings/blue-green.png" });
  await post("command", { id: config.green, action: "stop" });
  await until((s) => s.active === config.blue);
  assert.equal(await read(), "blue");
});
