import { testAdmin } from "./test-admin.mjs";
import { chromium } from "playwright-core";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { hash, token } from "./fleet.mjs";
import { connect } from "./storage.mjs";
export async function cleanup(env) {
  const sql = await connect();
  await sql.query(
    "DROP SCHEMA IF EXISTS flow_" +
      hash(path.resolve(env.STATE)).slice(0, 20) +
      " CASCADE",
  );
  await sql.end();
  fs.rmSync(env.STATE, { recursive: true, force: true });
}
test("기존 데이터 이전, 권한, 그룹, 호스팅, 편집기, 재기동", async (t) => {
  const env = {
    ...process.env,
    STATE: fs.mkdtempSync(".state-test-"),
    PORT: "43101",
  };
  const admin = token(),
    old = token();
  const flows = [{ type: "tab", id: "main", label: "test" }];
  fs.writeFileSync(
    env.STATE + "/db.json",
    JSON.stringify({
      admin,
      devices: [
        {
          id: "old",
          key: hash(old),
          name: "기존",
          versions: [{ flows }],
          generation: 2,
          running: true,
        },
      ],
    }),
  );
  let server;
  async function start() {
    server = spawn(process.execPath, ["server.mjs"], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    assert.equal(await testAdmin(server, env), admin);
  }
  async function stop() {
    if (server?.exitCode === null) {
      server.kill();
      await once(server, "exit");
    }
  }
  t.after(async () => {
    await stop();
    await cleanup(env);
  });
  await start();
  async function post(route, data = {}, key = admin, status = 200) {
    const res = await fetch("http://127.0.0.1:43101/" + route, {
      method: "POST",
      headers: { Authorization: "Bearer " + key },
      body: JSON.stringify(data),
    });
    const obj = await res.json();
    assert.equal(res.status, status, route + ": " + obj.error);
    return obj;
  }
  assert.deepEqual(
    (await post("sync", { report: { current: 0, status: "ok" } }, old)).flows,
    flows,
  );
  await post("team", { name: "B" });
  await post("project", { name: "scoped", team: "B" });
  const credentials = { login: "test", password: token() };
  await post("account", {
    ...credentials,
    name: "scope",
    team: "B",
    project: "scoped",
    role: "operator",
  });
  const login = await post("login", credentials);
  await post("register", { name: "invalid", app: "other" }, login.secret, 403);
  assert.equal((await post("overview", {}, login.secret)).devices.length, 0);
  await post("logout", {}, login.secret);
  await post("overview", {}, login.secret, 401);
  const { secret } = await post("invite", {
    team: "B",
    role: "operator",
    name: "operator",
  });
  const view = (
    await post("invite", { team: "B", role: "viewer", name: "viewer" })
  ).secret;
  await post("register", { name: "blocked" }, view, 403);
  await post("command", { id: "old", action: "stop" }, secret, 404);
  const a = await post("register", { name: "a" }, secret);
  const b = await post("register", { name: "b" }, secret);
  await post("snapshot", { id: a.id, flows, name: "v1" }, secret);
  const cmd = { id: a.id, group: "개발", ids: [a.id], flows, action: "deploy" };
  await post("command", cmd, secret, 409);
  cmd.ids.push(b.id);
  assert.equal((await post("command", cmd, secret)).count, 2);
  const overview = await post("overview", {}, view);
  assert.equal(overview.devices.length, 2);
  assert.ok(overview.devices.every((x) => x.versions.length === 1 && !x.key));
  assert.equal(overview.library.length, 1);
  await post(
    "settings",
    {
      id: b.id,
      name: "b",
      app: "기본 앱",
      group: "운영",
      env: { FLOW_LINE: "B" },
    },
    secret,
  );
  await post(
    "pipeline",
    {
      id: a.id,
      name: "release",
      snapshot: overview.library[0].id,
      stages: ["개발", "운영"],
    },
    secret,
  );
  const pipe = (await post("overview", {}, secret)).pipelines[0];
  await post("promote", { id: pipe.id, index: 0 }, secret);
  await post("promote", { id: pipe.id, index: 1 }, secret, 409);
  const next = await post(
    "sync",
    { report: { status: "시작 중", current: 0 } },
    a.secret,
  );
  await post(
    "sync",
    {
      report: {
        status: "실행 중",
        generation: next.generation,
        current: next.version,
      },
    },
    a.secret,
  );
  await post("promote", { id: pipe.id, index: 1 }, secret);
  await post("promote", { id: pipe.id, index: 1 }, secret, 409);
  assert.equal(
    (await post("sync", { report: { status: "ok" } }, b.secret)).env.FLOW_LINE,
    "B",
  );
  await post("rotate", { id: a.id });
  await post("sync", { report: { status: "ok" } }, a.secret, 401);
  const member = (await post("overview")).users.find(
    (x) => x.role === "viewer",
  );
  await post("revoke", { id: member.id });
  await post("overview", {}, view, 401);
  const { id } = await post("register", { name: "host", port: 41881 });
  const { password } = await post("editor", { id, enabled: true });
  let found;
  for (let i = 0; i < 45; i++) {
    await wait(500);
    found = (await post("devices")).find((x) => x.id === id);
    if (found.status === "실행 중" && found.generation === found.applied) break;
  }
  assert.ok(found.logs?.length && found.total > 0, JSON.stringify(found.logs));
  const base = "http://127.0.0.1:41881/editor/";
  assert.equal((await fetch(base + "flows")).status, 401);
  const auth = await fetch(base + "auth/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: "node-red-editor",
      grant_type: "password",
      scope: "*",
      username: "admin",
      password,
    }),
  });
  assert.ok((await auth.json()).access_token);
  assert.equal(found.transport, "MQTT");
  await post("editor-ticket", { id }, secret, 403);
  await wait(1000);
  const ticket = await post("editor-ticket", { id });
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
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
  await post("command", { id, action: "stop" });
  await stop();
  await start();
  assert.equal((await post("overview", {}, secret)).library.length, 1);
  assert.equal((await post("devices")).length, 4);
});
