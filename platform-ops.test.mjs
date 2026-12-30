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
test("M56–59 운영 정책, 조회 키 범위 및 폐기, Chrome 상태 화면", async (t) => {
  const dir = fs.mkdtempSync(".state-test-admin-"),
    schema = "flow_" + hash(path.resolve(dir)).slice(0, 20);
  const env = {
    ...process.env,
    PORT: "43559",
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
  const app = "공장 A";
  await post("project", { name: app });
  const { id } = await post("register", { name: "test", app });
  const other = await post("register", { name: "other" });
  const op = (await post("invite", { role: "operator", name: "op" })).secret;
  const flags = {
    blockDeploy: true,
    blockControl: true,
    blockPipeline: false,
    blockEditor: true,
    approval: true,
  };
  await post("operator-policy", flags, 403, op);
  await post("operator-policy", flags);
  await post("platform-status", {}, 403, op);
  assert.ok((await post("platform-status")).platform > 0);
  const key = await post("api-keys", {
    action: "issue",
    app,
    name: "MES",
    days: 7,
  });
  await stop();
  await start();
  for (const action of ["deploy", "restart"])
    await post("command", { id, action }, 403, op);
  await post("editor", { id, enabled: true }, 403, op);
  const overview = JSON.stringify(await post("overview"));
  assert.ok(
    !overview.includes(key.secret) && !overview.includes(hash(key.secret)),
  );
  const get = (p) =>
    fetch(base + "api/v1/" + p, {
      headers: { Authorization: "Bearer " + key.secret },
    });
  assert.equal((await (await get("openapi.json")).json()).openapi, "3.0.3");
  const rows = await (await get("devices")).json();
  assert.deepEqual(
    rows.map((d) => d.id),
    [id],
  );
  assert.ok(!("env" in rows[0]));
  assert.equal((await get("devices/" + other.id)).status, 404);
  await post("api-keys", { action: "revoke", id: key.id });
  assert.equal((await get("devices")).status, 401);
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 970 },
  });
  page.setDefaultTimeout(7000);
  await page.goto(base + "#" + admin);
  await page.locator("nav").getByText("플랫폼 관리").click();
  await page.getByText("프로세스 메모리").waitFor();
  if (process.env.FLOW_TEST_DATA === "1") await page.getByText(/Java 21 · 메모리 태그/).waitFor();
  assert.ok(await page.getByLabel("편집기 접근 차단").isChecked());
  await page.getByLabel("연동 범위").selectOption(app);
  await page.locator("input[name=control]").check();
  await page.locator("input[name=deploy]").check();
  await page.screenshot({
    path: "recordings/platform-admin.png",
    fullPage: true,
  });
  await page.getByPlaceholder("연동 이름").fill("Chrome");
  await page.getByText("API 키 발급", { exact: true }).click();
  await page.getByText("키 닫기", { exact: true }).click();
  await page
    .getByText("Chrome · " + app + " · 조회 · 제어 · 배포", { exact: true })
    .waitFor();
});
test("직접 배포 차단 상태에서 운영자가 첫 단계 진행, 마지막 단계는 별도 승인", () => {
  const team = "T",
    app = "P",
    user = { team, role: "operator", id: "operator", name: "op" };
  const stages = ["dev", "prod"];
  const db = {
    teams: [team],
    devices: stages.map((group) => ({
      id: group,
      name: group,
      team,
      app,
      group,
      generation: 1,
      versions: [],
      commands: [],
      env: {},
    })),
    catalog: [
      { kind: "operator-policy", team, blockDeploy: true, approval: true },
    ],
    audit: [],
    pipelines: [],
    library: [{ team, app, id: "snap", flows: [{ id: "f", type: "tab" }] }],
  };
  const reports = new Map();
  const { id } = execute(
    db,
    user,
    "/pipeline",
    {
      id: "dev",
      name: "test",
      snapshot: "snap",
      stages,
      protectedFinal: false,
    },
    reports,
  );
  assert.equal(db.pipelines[0].protectedFinal, true);
  execute(db, user, "/promote", { id, index: 0 }, reports);
  assert.throws(
    () => execute(db, user, "/promote", { id, index: 1 }, reports),
    /생성자가 아닌/,
  );
});
