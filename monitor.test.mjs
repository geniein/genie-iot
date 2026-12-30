import http from "node:http";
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
test(
  "M5 HTTP 장애, 확인, 자동 해제, 통신 단절과 재접속",
  { timeout: 115000 },
  async (t) => {
    const env = {
      ...process.env,
      STATE: fs.mkdtempSync(".state-test-"),
      PORT: "43110",
    };
    const received = [];
    const sink = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      received.push(JSON.parse(body));
      res.end("ok");
    });
    sink.listen(0, "127.0.0.1");
    await once(sink, "listening");
    t.after(() => sink.close());
    env.FLOW_ALERT_FILE = env.STATE + "/channels.json";
    fs.writeFileSync(
      env.FLOW_ALERT_FILE,
      JSON.stringify(
        ["webhook", "slack"].map((type) => ({
          id: type,
          type,
          team: "기본 팀",
          delayMinutes: 0,
          minimum: "critical",
          url: "http://127.0.0.1:" + sink.address().port + "/private",
        })),
      ),
    );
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
    const call = async (route, data = {}, code = 200, key = admin) => {
      const r = await fetch("http://127.0.0.1:43110/" + route, {
        method: "POST",
        headers: { authorization: "Bearer " + key },
        body: JSON.stringify(data),
      });
      assert.equal(r.status, code, await r.clone().text());
      return r.json();
    };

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
    const { id } = await call("register", { name: "HTTP Test", port: 41894 });
    const remote = await call("register", { name: "Remote" });
    const report = () =>
      call(
        "sync",
        { report: { generation: 1, current: 0, status: "실행 중", cpu: 5 } },
        200,
        remote.secret,
      );
    await report();
    const flows = flow("test");
    flows[2].func =
      "let n=context.get('count')||0;context.set('count',n+1);msg.statusCode=n===1?503:200;msg.payload='ok';return msg;";
    await call("command", { id, action: "deploy", healthPath, flows });
    const read = async () => (await call("overview")).devices;
    await eventually(
      async () => (await read())[0].versions[0].outcome === "success",
    );
    await call("monitor", { id, cpu: 80, ram: 90, path: "/wrong" }, 400);
    browser = await chromium.launch({ channel: "chrome" });
    const page = await browser.newPage({
      viewport: { width: 390, height: 900 },
    });
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => {
      window.notifications = [];
      window.Notification = class {
        static async requestPermission() {
          return "granted";
        }
        constructor(title, { body }) {
          window.notifications.push({ title, body });
        }
      };
    });
    await page.goto("http://127.0.0.1:43110/#" + admin);
    await page.getByText("통합 관제", { exact: true }).waitFor();
    await page.getByLabel("관제 앱").selectOption({ index: 1 });
    await page.getByLabel("관제 앱").selectOption({ index: 0 });
    await page.screenshot({
      path: "recordings/fleet-overview.png",
      fullPage: true,
    });
    await page.locator("nav").getByText("모니터링").click();
    await page.getByLabel("비교 장치 1").selectOption(id);
    await page.getByLabel("비교 장치 2").selectOption(remote.id);
    await page.getByRole("button", { name: "24시간", exact: true }).click();
    await page.getByLabel("비교 지표").selectOption("ram");
    const query = { team: "기본 팀", minutes: 1440, ids: [id, remote.id] };
    await call("resource-history", { ...query, team: "unrelated" }, 403);
    await call("resource-history", { ...query, minutes: 25 }, 400);
    await eventually(
      async () =>
        (await call("resource-history", query)).series[0].points.length > 0,
    );
    const csv = page.waitForEvent("download");
    await page.getByText("표본 내보내기").click();
    assert.ok(fs.readFileSync(await (await csv).path(), "utf8").includes(id));
    await page.screenshot({
      path: "recordings/resource-history.png",
      fullPage: true,
    });
    await page.getByText(/브라우저 알림 켜기/).click();
    await page.locator(".monitor summary").first().click();
    for (const [k, v] of Object.entries({
      factory: "울산 공장",
      line: "조립 1라인",
      equipment: "컨베이어",
      disk: "85",
    }))
      await page
        .locator(".monitor input[name=" + k + "]")
        .first()
        .fill(v);
    await page.getByLabel(/10초마다/).check();
    await page.getByText("설정 저장", { exact: true }).first().click();
    await eventually(async () =>
      (await read())[0].incidents.some((e) => e.kind === "http"),
    );
    await page.getByText(/health · HTTP 503/).waitFor();
    const alarm = page
      .locator(".monitor .line")
      .filter({ hasText: "HTTP 503" })
      .first();
    await alarm.getByRole("button", { name: "장애 분석" }).click();
    await alarm.getByText(/검사 경로의 응답 코드/).waitFor();
    await alarm.locator("li").filter({ hasText: "발생 · " }).first().waitFor();
    await page.locator(".task-toast button").evaluateAll(buttons=>buttons.forEach(button=>button.click()));
    await alarm.evaluate(el=>el.scrollIntoView({block:"center"}));
    await alarm.screenshot({ path: "recordings/incident-analysis.png" });
    await alarm.getByRole("button", { name: "분석 닫기" }).click();
    await eventually(
      () =>
        received.some((x) => x.kind === "http" && x.phase === "open") &&
        received.some((x) => x.text?.includes("HTTP Test")),
    );
    await page.getByLabel("공장 필터").selectOption({ label: "울산 공장" });
    await page.getByText("운영 보고서 조회").click();
    await page.getByText(/평균 복구/).waitFor();
    const file = page.waitForEvent("download");
    await page.getByText("CSV 다운로드").click();
    assert.match(
      fs.readFileSync(await (await file).path(), "utf8"),
      /HTTP Test/,
    );
    if (process.env.CAPTURE) {
      await page.setViewportSize({ width: 1440, height: 1040 });
      await page.screenshot({ path: "recordings/lifecycle/control.png" });
      await page.setViewportSize({ width: 390, height: 900 });
    }
    await page.waitForFunction(() =>
      window.notifications.some((n) => n.body.includes("HTTP Test")),
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );
    await page
      .locator(".monitor .line")
      .filter({ hasText: "HTTP 503" })
      .getByText("알림 확인", { exact: true })
      .click();
    await eventually(async () => (await read())[0].incidents[0].acknowledged);
    await eventually(async () => (await read())[0].incidents[0].resolved);
    await eventually(
      async () => (await read())[1].incidents[0]?.kind === "offline",
    );
    await report();
    await eventually(async () => (await read())[1].incidents[0].resolved);
    await eventually(() =>
      received.some((x) => x.kind === "http" && x.phase === "resolved"),
    );
    assert.equal(
      received.filter((x) => x.kind === "http" && x.phase === "open").length,
      1,
    );
    const state = await call("overview", { focus: id });
    assert.ok(state.devices[0].samples.some((s) => Number.isFinite(s.disk)));
    assert.ok(!JSON.stringify(state.channels).includes("/private"));
    await browser.close();
    await stop(server);
    await startServer();
    const [device] = await read();
    assert.equal(device.incidents.length, 1);
    assert.ok(device.incidents[0].acknowledged && device.incidents[0].resolved);
    assert.equal(device.monitor.path, healthPath);
    assert.equal(device.monitor.equipment, "컨베이어");
    assert.equal(device.monitor.disk, 85);
  },
);

import { monitor } from "./monitor.mjs";
test("M5 CPU·메모리 지속 시간, 중복 억제, 조회자·타 프로젝트 차단", async () => {
  const engine = await monitor({ query: async () => ({ rows: [] }) });
  const d = {
    id: "device",
    team: "A",
    app: "app",
    versions: [],
    running: true,
  };
  const tick = (now, cpu = 95) =>
    engine.evaluate(d, { seen: now, cpu, total: 100, memory: cpu }, now);
  await tick(0);
  await tick(29999);
  assert.equal(engine.read(d.id).length, 0);
  await tick(30000);
  await tick(32000);
  assert.equal(engine.read(d.id).length, 2);
  for (const user of [
    { role: "viewer", team: "A" },
    { role: "operator", team: "A", project: "other" },
  ]) {
    for (const route of ["/ack", "/monitor"])
      await assert.rejects(
        engine.command(route, user, { devices: [d] }, { id: d.id }),
        { code: 403 },
      );
  }
  await tick(33000, 45);
  assert.ok(engine.read(d.id).every((e) => e.resolved === 33000));
});

test("M12 디스크 임계값, 위치 검증과 MQTT 보고 단절", async () => {
  const m = await monitor({ query: async () => ({ rows: [] }) });
  const d = { id: "meter", team: "A", app: "P", versions: [] },
    user = { role: "admin" },
    db = { devices: [d] };
  const config = { id: d.id, cpu: 90, ram: 90, disk: 85, path: "", line: "L" };
  await assert.rejects(m.command("/monitor", user, db, config), { code: 400 });
  await m.command("/monitor", user, db, { ...config, factory: "plant" });
  const tick = (now, disk) =>
    m.evaluate(d, { seen: now, transport: "MQTT", disk }, now);
  await tick(1000, 85);
  await tick(30999, 87);
  assert.equal(m.read(d.id).length, 0);
  await tick(31000, 90);
  assert.equal(m.read(d.id)[0].kind, "disk");
  await tick(32000, 50);
  assert.equal(m.read(d.id)[0].resolved, 32000);
  await m.evaluate(d, { seen: 32000, transport: "MQTT" }, 47000);
  assert.match(m.read(d.id)[0].message, /MQTT/);
  await tick(48000, 20);
  assert.equal(m.read(d.id)[0].resolved, 48000);
});
