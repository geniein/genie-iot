import { test } from "node:test";
import assert from "node:assert/strict";
import { execute } from "./fleet.mjs";
import { reconcile } from "./rollout.mjs";
import { telemetry } from "./telemetry.mjs";
import { connect } from "./storage.mjs";

test("M51 운영 승인 분리, 최소 대기, 정상 실행 및 재시도 검사", () => {
  const team = "a",
    app = "plant";
  const stages = ["dev", "test", "production"];
  const devices = stages.map((group) => ({
    id: group,
    name: group,
    group,
    team,
    app,
    generation: 1,
    versions: [],
    commands: [],
    env: {},
  }));
  const db = {
    teams: [team],
    devices,
    audit: [],
    pipelines: [],
    library: [{ team, app, id: "snap", flows: [{ id: "f", type: "tab" }] }],
  };
  const reports = new Map();
  const creator = { id: "a", role: "admin", name: "등록자" },
    manager = { id: "b", role: "admin", name: "승인자" };
  const create = (waitMinutes) =>
    execute(
      db,
      creator,
      "/pipeline",
      {
        id: "dev",
        name: "검증",
        snapshot: "snap",
        stages,
        protectedFinal: true,
        waitMinutes,
      },
      reports,
    );
  assert.throws(() => create(-1), /대기 시간/);
  const { id } = create(2);
  const pipe = db.pipelines[0];
  const promote = (index, actor = creator) =>
    execute(db, actor, "/promote", { id, index }, reports);
  for (let i = 0; i < 2; i++) {
    promote(i);
    const d = devices[i];
    reports.set(d.id, {
      applied: d.generation,
      current: 1,
      status: "실행 중",
      seen: Date.now(),
    });
    reconcile(db, reports);
    assert.ok(pipe.steps[i].completed);
    assert.throws(() => promote(i + 1, manager), /대기 시간/);
    pipe.steps[i].completed -= 121000;
  }
  assert.throws(() => promote(2), /생성자가 아닌/);
  assert.throws(
    () => promote(2, { role: "operator", team, id: "op" }),
    /생성자가 아닌/,
  );
  reports.get("dev").failure = "failed";
  assert.throws(() => promote(2, manager), /실행 중/);
  reports.get("dev").failure = "";
  promote(2, manager);
  devices[2].versions[0].outcome = "failed";
  const retry = (actor) =>
    execute(db, actor, "/retry-stage", { id, index: 3, attempt: 1 }, reports);
  assert.throws(() => retry(creator), /생성자가 아닌/);
  retry(manager);
  assert.equal(pipe.steps[2].attempts.length, 2);
  assert.equal(devices[2].versions.length, 2);
});

test("M52 PostgreSQL 1분 집계, 재시작, 중복 방지 및 24시간 만료", async (t) => {
  const sql = await connect();
  t.after(() => sql.end());
  await sql.query(
    "CREATE TEMP TABLE samples(instance text,taken bigint,cpu real,ram real,disk real,PRIMARY KEY(instance,taken)); CREATE TEMP TABLE resource_minutes(instance text,taken bigint,cpu real,ram real,disk real,cpu_peak real,ram_peak real,disk_peak real,PRIMARY KEY(instance,taken))",
  );
  const base = Math.floor(Date.now() / 60000) * 60000;
  const m = await telemetry(sql);
  for (const [minutes, cpu] of [
    [1500, 99],
    [65, 42],
    [2, 10],
    [2, 40],
  ])
    m.report("unit", {
      seen: base - minutes * 60000 + (cpu === 40 ? 6000 : 0),
      cpu,
      memory: 2,
      total: 4,
      disk: 12,
    });
  await m.flush();
  const fresh = await telemetry(sql);
  await fresh.flush();
  const points = async (minutes) =>
    (await fresh.range(["unit"], minutes)).series[0].points;
  assert.equal((await points(1440)).length, 2);
  const [p] = await points(60);
  assert.equal(p.cpu, 25);
  assert.equal(p.cpu_peak, 40);
  assert.equal(p.ram, 50);
  assert.equal((await points(10)).length, 2);
  assert.equal(
    (await sql.query("SELECT count(*)::int n FROM resource_minutes")).rows[0].n,
    2,
  );
});

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { testAdmin } from "./test-admin.mjs";
import { hash } from "./fleet.mjs";
test(
  "M50–52 Chrome 관제에서 배포 승인과 세 장치 비교로 이동",
  { timeout: 60000 },
  async (t) => {
    const env = {
      ...process.env,
      PORT: "43552",
      STATE: fs.mkdtempSync(".state-test-center-"),
    };
    const schema = "flow_" + hash(path.resolve(env.STATE)).slice(0, 20);
    const base = "http://127.0.0.1:" + env.PORT + "/";
    const server = spawn(process.execPath, ["server.mjs"], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    let browser, sql, timer;
    t.after(async () => {
      clearInterval(timer);
      await browser?.close();
      if (server.exitCode === null && !server.signalCode) {
        server.kill();
        await once(server, "exit");
      }
      if (sql) {
        await sql.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
        await sql.end();
      }
      fs.rmSync(env.STATE, { recursive: true, force: true });
    });
    const admin = await testAdmin(server, env);
    sql = await connect();
    const post = async (route, body = {}, key = admin) => {
      const r = await fetch(base + route, {
        method: "POST",
        headers: { authorization: "Bearer " + key },
        body: JSON.stringify(body),
      });
      const json = await r.json();
      assert.equal(r.status, 200, json.error);
      return json;
    };
    const stages = ["개발 라인", "품질 검증", "생산 라인"],
      devices = [];
    for (const [i, group] of stages.entries()) {
      const d = await post("register", {
        name: ["Edge 개발기", "공정 검증기", "조립 1호기"][i],
        group,
      });
      devices.push(d);
      await sql.query(
        "INSERT INTO " +
          schema +
          ".resource_minutes SELECT $1,$2::bigint-i*60000,c,35+i%8,43,c+2,43,43 FROM (SELECT i,20+$3::int*18+10*sin(i/4.0)+i%5 c FROM generate_series(1,59) i) t",
        [d.id, Math.floor(Date.now() / 60000) * 60000, i],
      );
    }
    const beat = async () =>
      Promise.all(
        devices.map(async (d, i) => {
          const cmd = await post(
            "sync",
            {
              report: {
                status: "실행 중",
                current: d.version || 0,
                generation: d.generation || 1,
                cpu: 22 + i * 18,
                total: 1024,
                memory: 410,
                disk: 43,
              },
            },
            d.secret,
          );
          Object.assign(d, {
            generation: cmd.generation,
            version: cmd.version,
          });
        }),
      );
    await beat();
    timer = setInterval(() => beat().catch(() => {}), 1500);
    const id = devices[0].id;
    await post("snapshot", {
      id,
      name: "온도 수집 v2",
      flows: [{ id: "main", type: "tab", label: "line" }],
    });
    const snapshot = (await post("overview")).library[0].id;
    await post("pipeline", {
      id,
      snapshot,
      name: "온도 수집 배포",
      stages,
      protectedFinal: true,
    });
    browser = await chromium.launch({ channel: "chrome" });
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1080 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + "#" + admin);
    await page.getByRole("button", { name: /온도 수집 배포/ }).click();
    const approve = async (name) => {
      await page.getByRole("button", { name: name + " 배포 승인" }).click();
      await page.locator("[data-confirm]").click();
    };
    await approve(stages[0]);
    await approve(stages[1]);
    await page
      .getByText("생성자 외 관리자의 운영 승인이 필요합니다.")
      .waitFor();
    assert.ok(
      await page
        .getByRole("button", { name: "생산 라인 배포 승인" })
        .isDisabled(),
    );
    await page.getByText("2/3단계 완료", { exact: false }).waitFor();
    fs.mkdirSync("recordings", { recursive: true });
    const shot = async (name) =>
      page.screenshot({ path: "recordings/" + name + ".png", fullPage: true });
    await page.locator(".task-toast").first().waitFor({ state: "hidden" });
    await shot("release-stages");
    await page.locator("nav").getByText("개요", { exact: true }).click();
    await page.getByText("통합 관제").waitFor();
    await shot("operations-center");
    await page.locator("nav").getByText("모니터링", { exact: true }).click();
    await page.getByLabel("비교 장치 2").selectOption(devices[1].id);
    await page.getByLabel("비교 장치 3").selectOption(devices[2].id);
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.trend-frame path[fill="none"]').length ===
        3,
    );
    await shot("resource-comparison");
    assert.deepEqual(errors, []);
  },
);
