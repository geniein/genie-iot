import { testAdmin } from "./test-admin.mjs";
import { chromium } from "playwright-core";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
test("M11 순차 배포 실패 중단과 일괄 복원", { timeout: 115000 }, async (t) => {
  const env = {
    ...process.env,
    STATE: fs.mkdtempSync(".state-test-"),
    PORT: "43129",
  };
  let server, admin, browser;
  const startServer = async () => {
    server = spawn(process.execPath, ["server.mjs"], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    admin = await testAdmin(server, env);
  };
  t.after(async () => {
    await browser?.close();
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
  const call = async (route, data = {}, code = 200) => {
    const r = await fetch("http://127.0.0.1:43129/" + route, {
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
    const config = {
      name: "Agent " + i,
      app: "Test",
      group: "production",
    };
    const { id } = await call("register", { ...config, port: 41921 + i });
    ids.push(id);
    await call("settings", {
      ...config,
      id,
      env: { FLOW_TEST: ["ok", "bad", "ok"][i] },
    });
    await call("command", {
      id,
      action: "deploy",
      flows: flow("base"),
      healthPath,
    });
  }
  const success = (d) => d.versions.at(-1)?.outcome === "success";
  await eventually(async () => (await list()).every(success), 35000);
  const id = ids[0];
  await call(
    "snapshot",
    { id, name: "invalid", flows: flow("candidate"), healthPath: "/missing" },
    400,
  );
  const { id: snapshot } = await call("snapshot", {
    id,
    name: "candidate",
    flows: flow("candidate"),
    healthPath,
    includeEnv: true,
  });
  const ds = await list();
  const team = ds[0].team;
  const request = {
    team,
    app: "Test",
    group: "production",
    snapshot,
    action: "create",
    size: 1,
    threshold: 50,
    expected: Object.fromEntries(ds.map((d) => [d.id, d.generation])),
  };
  const state = async () => (await call("overview")).waves[0];
  const { id: wave } = await call("wave", request);
  await call("wave", request, 409);
  await eventually(async () => (await state()).status === "blocked", 45000);
  assert.deepEqual(
    (await state()).targets.map((t) => t.result),
    ["success", "rollback", undefined],
  );
  assert.equal((await list())[2].versions.length, 1);
  await stop(server);
  await startServer();
  assert.equal((await state()).status, "blocked");
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 990 },
  });
  page.setDefaultTimeout(8000);
  await page.goto("http://127.0.0.1:43129/#" + admin);
  await page.locator("nav").getByText("파이프라인", { exact: true }).click();
  await page.locator(".wave-panel summary").first().click();
  await page.getByText("누적 실패율 임계값 도달", { exact: true }).waitFor();
  if (process.env.CAPTURE)
    await page.screenshot({ path: "recordings/lifecycle/wave.png" });
  await page.setViewportSize({ width: 390, height: 900 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  );
  await page
    .locator(".wave-panel")
    .getByText("일괄 롤백", { exact: true })
    .click();
  await page
    .locator("dialog button")
    .getByText("일괄 롤백", { exact: true })
    .click();
  await eventually(async () => (await state()).status === "restored", 35000);
  for (let i = 0; i < 3; i++)
    assert.equal(
      await (await fetch("http://127.0.0.1:" + (41921 + i) + "/health")).text(),
      "base",
    );
  await page.getByText("롤백 완료", { exact: false }).first().waitFor();
  await page.locator(".wave-panel form button").click();
  await page
    .locator("dialog button")
    .getByText("배포 시작", { exact: true })
    .click();
  await page
    .locator(".wave-panel")
    .getByText("추가 배포 중단", { exact: true })
    .first()
    .click();
  await page
    .locator("dialog button")
    .getByText("추가 배포 중단", { exact: true })
    .click();
  await eventually(async () => (await state()).status === "stopped");
  const stopped = await state();
  assert.equal(stopped.targets[2].version, undefined);
  await call("command", { id: ids[0], action: "restart" });
  await call(
    "wave",
    { team, id: stopped.id, status: "stopped", action: "rollback" },
    409,
  );
  assert.equal((await state()).status, "stopped");
});

test("순차 배포 권한, 묶음 크기, 응답 시간 초과", async () => {
  const { advanceWave, waveCommand } = await import("./waves.mjs");
  const snap = {
    id: "snap",
    team: "team",
    name: "test",
    flows: [{ type: "tab", id: "tab" }],
  };
  const devices = Array.from({ length: 4 }, (_, i) => ({
    id: String(i),
    team: "team",
    app: "app",
    group: "group",
    generation: 1,
    running: true,
    versions: [{ ...snap, outcome: "success" }],
  }));
  const reports = new Map(
    devices.map((d) => [
      d.id,
      { applied: 1, current: 1, status: "실행 중", seen: Date.now() },
    ]),
  );
  const db = { devices, library: [snap], audit: [], waves: [] };
  const request = {
    action: "create",
    snapshot: "snap",
    team: "team",
    app: "app",
    group: "group",
    size: 2,
    threshold: 100,
    expected: { 0: 1, 1: 1, 2: 1, 3: 1 },
  };
  assert.throws(() => waveCommand(db, { role: "operator" }, request, reports), {
    code: 403,
  });
  waveCommand(db, { role: "admin", name: "a" }, request, reports);
  const w = db.waves[0];
  assert.deepEqual(
    devices.map((d) => d.generation),
    [2, 1, 1, 1],
  );
  devices[0].versions[1].outcome = "success";
  advanceWave(db, w, reports);
  assert.deepEqual(
    devices.map((d) => d.generation),
    [2, 2, 2, 1],
  );
  devices[1].versions[1].time = Date.now() - 121000;
  devices[2].versions[1].outcome = "success";
  advanceWave(db, w, reports);
  assert.equal(w.status, "blocked");
  assert.equal(w.targets[1].result, "timeout");
  assert.equal(devices[3].versions.length, 1);
});
