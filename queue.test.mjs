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
  "M15 장치 큐, 중복 방지, 재시작, 재시도, 즉시 중지",
  { timeout: 120000 },
  async (t) => {
    const env = {
      ...process.env,
      STATE: fs.mkdtempSync(".state-test-"),
      PORT: "43298",
    };
    const base = "http://127.0.0.1:43298/";
    let admin = token(),
      server;
    const secret = token(),
      privateValue = token(),
      flows = [{ id: "a", type: "tab", label: "check" }];
    const keys = Array.from({ length: 1 }, (_, i) => (i ? token() : secret));
    const devices = Array.from({ length: 1 }, (_, i) => ({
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
    const team = "기본 팀",
      id = "d0";
    const queue = (action, items = {}, code = 200, key = admin) =>
      post("queue", { action, id, team, ...items }, key, code);
    const list = async () => (await queue("list")).entries;
    const sync = (generation, status = "실행 중", failure = "") =>
      post(
        "sync",
        { report: { status, generation, current: 1, failure } },
        secret,
      );
    const until = async (fn) => {
      for (let i = 0; i < 120; i++) {
        const result = await fn();
        if (result) return result;
        await wait(150);
      }
      assert.fail(fn.toString());
    };
    const input = {
      steps: [{ action: "stop" }, { action: "start" }],
      expected: 2,
      requestId: token(),
    };
    const r = await queue("enqueue", input);
    assert.deepEqual(await queue("enqueue", input), r);
    await queue("enqueue", { ...input, ttl: 90 }, 409);
    const viewer = (
      await post("invite", { team, name: "Read", role: "viewer" })
    ).secret;
    await queue("list", {}, 403, viewer);
    assert.equal((await list()).length, 2);
    await stop();
    await start();
    assert.deepEqual(await queue("enqueue", input), r);
    assert.equal((await list()).length, 2);
    await sync(2);
    await until(async () => (await list()).some((x) => x.status === "issued"));
    const first = await sync(2);
    assert.equal(first.running, false);
    assert.equal(first.generation, 3);
    await sync(2, "중지됨");
    await wait(600);
    assert.equal((await sync(2)).generation, 3);
    await sync(3, "중지됨");
    await until(async () => (await sync(3, "중지됨")).generation === 4);
    await sync(4);
    await until(async () =>
      (await list()).every((x) => x.status === "success"),
    );
    await queue("enqueue", {
      expected: 4,
      steps: [{ action: "restart" }],
      retries: 1,
    });
    await until(async () => (await sync(4)).generation === 5);
    await sync(5, "배포 실패", "fixture");
    await until(async () => (await list())[0].status === "backoff");
    assert.equal((await sync(5, "배포 실패", "fixture")).generation, 5);
    await until(
      async () => (await sync(5, "배포 실패", "fixture")).generation === 6,
    );
    await sync(6);
    await until(async () => (await list())[0].status === "success");
    assert.equal((await list())[0].attempts, 2);
    await queue("enqueue", {
      expected: 6,
      steps: [{ action: "stop" }, { action: "start" }],
    });
    const q = await list();
    await queue("cancel", { commandId: q[0].id });
    assert.equal((await list())[0].status, "cancelled");
    const immediate = {
      id,
      action: "stop",
      expected: { [id]: 6 },
      requestId: token(),
    };
    assert.deepEqual(
      await post("command", immediate),
      await post("command", immediate),
    );
    assert.equal((await sync(6)).generation, 7);
    await sync(7, "중지됨");
    await until(async () => (await list())[0].status === "success");
    assert.ok((await list()).some((x) => x.status === "superseded"));
    if (process.env.CAPTURE) {
      const browser = await chromium.launch({ channel: "chrome" });
      try {
        const page = await browser.newPage({
          viewport: { width: 1440, height: 1020 },
        });
        page.setDefaultTimeout(8000);
        await page.goto(base + "#" + admin);
        await page.locator("nav").getByText("인프라 운영").click();
        await page.getByText("명령 큐", { exact: true }).click();
        await page.getByText("적용 완료", { exact: true }).first().waitFor();
        await wait(8200);
        await page.locator('select[name="sequence"]').selectOption("cycle");
        await page.getByRole("button", { name: "큐에 등록" }).click();
        await page.locator("[data-confirm]").click();
        await page.getByText("처리 현황 · 2건 대기").waitFor();
        await page.screenshot({ path: "recordings/m15/queue.png" });
        await page.setViewportSize({ width: 390, height: 900 });
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await page.getByRole("button", { name: "대기 취소" }).first().click();
        await page.locator("[data-confirm]").click();
        await page.getByText("처리 현황 · 0건 대기").waitFor();
      } finally {
        await browser.close();
      }
    }
  },
);
import { chromium } from "playwright-core";
import { setTimeout as wait } from "node:timers/promises";

import { control, advanceQueue, observe } from "./command-queue.mjs";
test("M15 대기 만료와 한도, 실패와 후속 차단, 장치 비활성화", () => {
  const d = { id: "test", team: "test", generation: 1, versions: [] };
  const db = { devices: [d], audit: [], library: [] };
  const enqueue = (steps) =>
    control(
      db,
      { name: "관리자", role: "admin" },
      {
        action: "enqueue",
        id: d.id,
        team: d.team,
        expected: d.generation,
        ttl: 30,
        steps,
      },
    );
  const steps = [{ action: "stop" }, { action: "start" }];
  assert.throws(() => enqueue(Array(21).fill(steps[0])));
  assert.throws(() => enqueue([{ action: "deploy", snapshot: "other" }]));
  enqueue(steps);
  advanceQueue(db, new Map(), Date.now() + 31000);
  const statuses = () => d.commands.slice(0, 2).map((x) => x.status);
  assert.deepEqual(statuses(), ["blocked", "expired"]);
  enqueue(steps);
  advanceQueue(db, new Map([[d.id, { applied: 1, seen: Date.now() }]]));
  observe(
    db,
    d,
    { applied: 2, seen: Date.now(), failure: "failed" },
    Date.now(),
  );
  assert.deepEqual(statuses(), ["blocked", "failed"]);
  enqueue(steps);
  d.disabled = true;
  observe(db, d, null, Date.now());
  assert.deepEqual(statuses(), ["superseded", "superseded"]);
});
test("M15 앞 명령이 오프라인 대기 중이어도 짧은 기한의 후속 명령만 만료", () => {
  const d = { id: "test", team: "test", generation: 1, versions: [] };
  const db = { devices: [d], audit: [], library: [] };
  for (const ttl of [3600, 30, 600])
    control(
      db,
      { name: "관리자", role: "admin" },
      {
        action: "enqueue",
        id: d.id,
        team: d.team,
        expected: d.generation,
        ttl,
        steps: [{ action: "restart" }],
      },
    );
  advanceQueue(db, new Map(), Date.now() + 31000);
  assert.deepEqual(
    d.commands.map((x) => x.status),
    ["blocked", "expired", "waiting"],
  );
});
