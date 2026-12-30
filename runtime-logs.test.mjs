import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import fs from "node:fs";
import { chromium } from "playwright-core";
import { testAdmin } from "./test-admin.mjs";
import { connect } from "./storage.mjs";
import { hash } from "./fleet.mjs";
test("M37 로그 권한·중복 방지·실시간·보관·내보내기", async (t) => {
  const dir = fs.mkdtempSync(".state-test-logs-");
  const env = { ...process.env, STATE: dir, PORT: "43337" };
  const server = spawn(process.execPath, ["server.mjs"], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  let browser;
  t.after(async () => {
    await browser?.close();
    if (server.exitCode === null) {
      server.kill();
      await once(server, "exit");
    }
    const sql = await connect();
    try {
      await sql.query(
        "DROP SCHEMA IF EXISTS flow_" +
          hash(path.resolve(dir)).slice(0, 20) +
          " CASCADE",
      );
    } finally {
      await sql.end();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  const admin = await testAdmin(server, env),
    base = "http://127.0.0.1:43337/",
    team = "기본 팀";
  async function post(route, body, key = admin, code = 200) {
    const response = await fetch(base + route, {
      method: "POST",
      headers: { Authorization: "Bearer " + key },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, code, route + " " + result.error);
    return result;
  }
  const { id, secret } = await post("register", {
    name: "MacBook Edge",
    team,
    app: "HTTP Lab",
  });
  const viewer = (
    await post("invite", { team, role: "viewer", name: "viewer" })
  ).secret;
  const operator = (
    await post("invite", { team, role: "operator", name: "ops" })
  ).secret;
  await post("logs", { id }, viewer, 403);
  await post("logs", { id, action: "retain", days: 1 }, operator, 403);
  await post("logs", { id, action: "retain", days: 0 }, admin, 400);
  const now = Date.now();
  const batch = (items) =>
    post(
      "sync",
      {
        report: {
          generation: 1,
          status: "실행 중",
          current: 0,
          agent: "0.16.0",
          redVersion: "5.0.12",
          cpu: 23,
          memory: 20,
          total: 100,
          disk: 33,
          logBatch: items,
        },
      },
      secret,
    );
  const sample = (n, message, time = now) => ({
    id: "event-" + n,
    time,
    message,
  });
  const input = [
    sample(0, "[warn] old", now - 2 * 86400000),
    sample(1, "[info] demo"),
    sample(2, "[info] demo"),
  ];
  await batch(input);
  assert.equal((await post("logs", { id }, operator)).rows.length, 3);
  assert.equal((await batch(input)).logAck, "event-2");
  assert.equal(
    (
      await post("logs", {
        id,
        level: "info",
        q: "DEMO",
        from: now - 100,
        to: now + 100,
      })
    ).rows.length,
    2,
  );
  await post("logs", { id, action: "retain", days: 1 });
  assert.equal((await post("logs", { id })).rows.length, 2);
  browser = await chromium.launch({ channel: "chrome" });
  const p = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  p.on("pageerror", (e) => console.error(e.message));
  p.setDefaultTimeout(8000);
  await p.goto(base + "#" + admin);
  await p.locator("nav").getByText("운영 로그", { exact: true }).click();
  await p.getByText("실시간", { exact: true }).waitFor();
  await batch([sample(3, "[warn] EDGE-TICK #1")]);
  await p.getByText("[warn] EDGE-TICK #1", { exact: true }).waitFor();
  await p.getByText("화면 고정", { exact: true }).click();
  await batch([sample(4, "[warn] EDGE-TICK #2")]);
  await p.waitForTimeout(450);
  assert.equal(
    await p.getByText("[warn] EDGE-TICK #2", { exact: true }).count(),
    0,
  );
  await p.getByText("다시 수신", { exact: true }).click();
  await p.getByLabel("로그 검색").fill("EDGE-TICK");
  await p.getByText("[warn] EDGE-TICK #2", { exact: true }).waitFor();
  for (const format of ["CSV", "TXT"]) {
    const [down] = await Promise.all([
      p.waitForEvent("download"),
      p.getByRole("button", { name: format, exact: true }).click(),
    ]);
    const data = fs.readFileSync(await down.path(), "utf8");
    assert.ok(data.includes("EDGE-TICK #2") && !data.includes("demo"));
  }
  await p.screenshot({ path: "recordings/runtime-logs.png" });
  await p.locator(".theme-switch").click();
  await p.screenshot({ path: "recordings/runtime-logs-dark.png" });
  for (let i = 0; i < 5; i++)
    await batch(
      Array.from({ length: 60 }, (_, j) =>
        sample(20 + i * 60 + j, "batch row " + (i * 60 + j)),
      ),
    );
  const newest = await post("logs", { id, q: "batch row" });
  assert.equal(newest.rows.length, 250);
  assert.equal(newest.more, true);
  const earlier = await post("logs", {
    id,
    q: "batch row",
    before: newest.rows[0].id,
  });
  assert.equal(earlier.rows.length, 50);
  assert.equal(earlier.more, false);
  await p.setViewportSize({ width: 390, height: 840 });
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
});
