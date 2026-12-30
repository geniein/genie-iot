import { testAdmin } from "./test-admin.mjs";
import { tlsFixture } from "./tls-fixture.mjs";
import { connect } from "./storage.mjs";
import { hash } from "./fleet.mjs";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
test("장치 등록 및 실제 Node-RED 배포", async (t) => {
  const env = {
    ...process.env,
    STATE: fs.mkdtempSync(".state-test-"),
    PORT: "43100",
    RED_PORT: "41880",
  };
  Object.assign(env, tlsFixture(env.STATE));
  const server = spawn(process.execPath, ["server.mjs"], { env });
  let browser, agent;
  t.after(async () => {
    await browser?.close();
    if (agent && agent.exitCode === null) {
      agent.kill();
      await once(agent, "exit");
    }
    server.kill();
    await once(server, "exit");
    await cleanup(env);
  });
  const url =
    "http://127.0.0.1:" + env.PORT + "/#" + (await testAdmin(server, env));
  assert.equal(
    (await fetch(url.split("#")[0] + "devices", { method: "POST" })).status,
    401,
  );
  browser = await chromium.launch({ channel: "chrome" });
  const p = await browser.newPage();
  p.setDefaultTimeout(13000);
  await p.goto(url);
  await p.click("#add");
  await p.fill("#name", "서울 테스트 01");
  await p.click("#register button");
  await p.waitForSelector("#cmd");
  env.DEVICE_TOKEN = (await p.inputValue("#cmd")).split("=")[1].split(" ")[0];
  await p.click("#close");
  agent = spawn("agent/target/debug/flow-agent", [], { env, stdio: "inherit" });
  await p.getByText("● 실행 중").waitFor();
  await p.getByPlaceholder("기본 구성").fill("random");
  const nodes = JSON.parse(await p.inputValue("#editor"));
  await p.fill(
    "#editor",
    JSON.stringify([
      ...nodes,
      {
        id: "rng",
        type: "random",
        low: "1",
        high: "100",
        property: "payload",
        inte: "true",
        z: "main",
        wires: [[]],
        x: 300,
        y: 240,
      },
    ]),
  );
  await p.click("#deploy");
  const dialog = p.locator(".action-dialog");
  await dialog.waitFor();
  assert.equal(
    await dialog.locator(".change-list details").count(),
    nodes.length + 1,
  );
  assert.equal(
    await p
      .locator("[data-cancel]")
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await p.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await p.evaluate(() => document.activeElement.id), "deploy");
  let resume;
  const gate = new Promise((resolve) => {
    resume = resolve;
  });
  await p.route(
    "**/command",
    async (route) => {
      await gate;
      await route.continue();
    },
    { times: 1 },
  );
  await p.click("#deploy");
  await dialog.locator("[data-confirm]").click();
  try {
    await p
      .locator(".task-progress")
      .filter({ hasText: "플로우 배포 요청 중" })
      .waitFor();
    assert.ok(await p.isDisabled("#deploy"));
  } finally {
    resume();
  }
  await p
    .locator(".task-toast.info")
    .getByText("플로우 배포 요청 접수")
    .waitFor();
  await p.getByText("적용 파일 v1").waitFor();
  await p.getByText("● 실행 중").waitFor();
  await p
    .locator(".task-toast.success")
    .getByText("플로우 배포 적용 완료")
    .waitFor();
  const hello = () =>
    fetch("http://127.0.0.1:41880/hello").then((r) => r.text());
  assert.equal(await hello(), "Hello Flow");
  for (const width of [1440, 390]) {
    await p.setViewportSize({ width, height: 900 });
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  }
  await p.click("[data-action=stop]");
  await p.getByText("● 중지됨").waitFor();
  await assert.rejects(hello);
  await p.click("[data-action=start]");
  await p.getByText("● 실행 중").waitFor();
  assert.equal(await hello(), "Hello Flow");
  const admin = url.split("#")[1];
  const call = async (route, body = {}) => {
    const res = await fetch(url.split("#")[0] + route, {
      method: "POST",
      headers: { Authorization: "Bearer " + admin },
      body: JSON.stringify(body),
    });
    return res.json();
  };
  const { id } = (await call("devices"))[0];
  const editorAuth = await call("editor", { id, enabled: true });
  let ticket;
  for (let n = 0; n < 30 && !ticket?.url; n++) {
    await p.waitForTimeout(500);
    ticket = await call("editor-ticket", { id });
  }
  assert.ok(ticket?.url);
  const opened = await p.context().request.get(ticket.url);
  assert.equal(opened.status(), 200);
  assert.match(await opened.text(), /Node-RED/);
  const denied = await p
    .context()
    .request.post(new URL("flows", opened.url()).href, {
      data: [{ id: "denied", type: "tab" }],
    });
  assert.equal(denied.status(), 401);
  assert.equal((await call("overview")).library.length, 0);
  const bring = p.getByRole("button", { name: "장치에서 초안 가져오기" });
  await p.waitForSelector(".editor-tools button:enabled.ts-button");
  const [popup] = await Promise.all([
    p.waitForEvent("popup"),
    p.getByRole("button", { name: "편집기 열기" }).click(),
  ]);

  await popup.waitForURL("**/editor/");
  popup.setDefaultTimeout(9000);
  await popup.locator('input[type="password"]:visible').first().waitFor();
  await popup.locator('input[type="text"]:visible').first().fill("admin");
  await popup
    .locator('input[type="password"]:visible')
    .first()
    .fill(editorAuth.password);
  await popup.locator('input[type="password"]:visible').first().press("Enter");
  await popup.locator("#red-ui-workspace-chart").waitFor();
  assert.match(await popup.title(), /Node-RED/);
  const beforeEdit = (await call("devices"))[0];
  const decline = popup.getByText("No, do not enable notifications", {
    exact: true,
  });
  await decline.click();
  await popup.locator(".red-ui-tourGuide-popover").first().waitFor();
  await popup.waitForTimeout(800);
  await popup.keyboard.press("Escape");
  await popup
    .locator(".red-ui-tab-label")
    .filter({ hasText: "Hello Flow" })
    .first()
    .dblclick();
  await popup.locator("#node-input-name").fill("서울 공장 · Hello Flow");
  await popup.locator("#node-dialog-ok").click();
  const deployed = popup.waitForResponse(
    (r) => r.url().endsWith("/editor/flows") && r.request().method() === "POST",
  );
  await popup.locator("#red-ui-header-button-deploy").click();
  assert.ok((await deployed).ok());
  await p.locator(".editor-history").getByText("자동 저장 #1").waitFor();
  const saved = await call("overview");
  const snap = saved.library.find(
    (x) => x.sourceId === id && x.editorSequence === 1,
  );
  assert.equal(
    snap.flows.find((n) => n.id === "main").label,
    "서울 공장 · Hello Flow",
  );
  assert.equal(saved.devices[0].generation, beforeEdit.generation);
  assert.equal(saved.devices[0].versions.length, beforeEdit.versions.length);
  const sql = await connect();
  try {
    const { rows } = await sql.query(
      "SELECT data FROM flow_" +
        hash(path.resolve(env.STATE)).slice(0, 20) +
        ".library WHERE id=$1",
      [snap.id],
    );
    assert.equal(rows[0].data.editorSequence, 1);
    assert.ok(!JSON.stringify(rows[0].data).includes(editorAuth.password));
  } finally {
    await sql.end();
  }
  await popup.setViewportSize({ width: 1440, height: 960 });
  assert.equal(
    await popup.evaluate(
      async () =>
        (await fetch("flow-platform", { method: "POST", body: "{}" })).status,
    ),
    403,
  );
  await popup.evaluate(() => RED.sidebar.show("debug"));
  const panel = popup.locator("#fp-panel");
  await panel.getByText("서울 테스트 01", { exact: true }).waitFor();
  if (env.NODE_RED_EXPECTED_VERSION)
    await panel
      .getByText("Node-RED " + env.NODE_RED_EXPECTED_VERSION, { exact: false })
      .waitFor();
  await panel.getByLabel("스냅샷 이름").fill("현장 테스트");
  const dock = popup.locator("#fp-dock");
  const debug = popup.locator("#red-ui-sidebar .red-ui-debug-content-list:visible").first();
  const original = await debug.boundingBox();
  if (process.env.CAPTURE_DOCK) await popup.locator("#red-ui-sidebar").screenshot({path: "recordings/dock-open.png"});
  await dock.getByRole("button", { name: "Flow Platform 접기" }).click();
  assert.equal(await panel.isVisible(), false);
  assert.equal((await dock.innerText()).trim(), "● 연결됨");
  assert.equal((await dock.boundingBox()).height, 34);
  assert.ok((await debug.boundingBox()).height > original.height + 100);
  if (process.env.CAPTURE_DOCK) await popup.locator("#red-ui-sidebar").screenshot({path: "recordings/dock-folded.png"});
  const ping = await popup.waitForResponse(
    (r) =>
      r.url().endsWith("/editor/flow-platform") &&
      r.request().postDataJSON().action === "connection",
  );
  assert.deepEqual(await ping.json(), { online: true });
  if (process.env.CAPTURE_SIDEBAR)
    await popup.screenshot({ path: "recordings/sidebar-folded.png" });
  await dock.getByRole("button", { name: "Flow Platform 펼치기" }).click();
  assert.equal((await debug.boundingBox()).height, original.height);
  assert.equal(
    await panel.getByLabel("스냅샷 이름").inputValue(),
    "현장 테스트",
  );
  await panel.getByRole("button", { name: "편집본 저장" }).click();
  await panel.getByText("현장 테스트", { exact: true }).waitFor();
  await panel.getByText("팀 라이브러리", { exact: true }).click();
  await panel.getByText("현장 테스트", { exact: true }).waitFor();
  await panel.getByText("배포 이력", { exact: true }).click();
  await panel.getByText("비교 · 복원", { exact: true }).first().click();
  await panel.getByText("복원 배포", { exact: true }).waitFor();
  if (process.env.CAPTURE_SIDEBAR)
    await popup.screenshot({
      path: process.env.SIDEBAR_RESTORE
        ? "recordings/sidebar-restore.png"
        : "recordings/sidebar.png",
    });
  await panel.getByText("환경 · 로그", { exact: true }).click();
  await panel.locator("pre").waitFor();
  await panel.getByLabel("로그 검색").fill("no-such-test-log-442");
  await panel.getByText("일시정지", { exact: true }).click();
  await panel.getByText("일치하는 로그가 없습니다.").waitFor();
  await panel.getByText("다시 수신", { exact: true }).click();
  await panel.getByText("장치 진단", { exact: true }).click();
  await panel.getByText("자동 복구", { exact: true }).waitFor();
  await panel.getByLabel("CPU", { exact: true }).waitFor();
  if (process.env.CAPTURE_SIDEBAR)
    await popup.screenshot({ path: "recordings/sidebar-health.png" });
  await panel.getByText("환경 · 로그", { exact: true }).click();
  await panel.getByLabel("로그 검색").fill("");
  assert.ok(!(await panel.innerText()).includes(env.DEVICE_TOKEN));
  if (process.env.SIDEBAR_RESTORE === "1") {
    await panel.getByText("스냅샷", { exact: true }).click();
    await panel.getByText("비교 · 복원", { exact: true }).first().click();
    await panel.getByText("복원 배포", { exact: true }).click();
    for (let i = 0; i < 80; i++) {
      const device = (await call("devices"))[0];
      if (
        device.versions.length === 2 &&
        device.versions[1].outcome === "success"
      ) {
        assert.equal(
          device.versions[1].flows.find((x) => x.id === "main").label,
          "서울 공장 · Hello Flow",
        );
        assert.equal(await hello(), "Hello Flow");
        return;
      }
      await p.waitForTimeout(350);
    }
    assert.fail(
      "사이드바 복원 시간 초과 " + (await panel.innerText().catch(() => "")),
    );
  }
  await popup.close();
  const local = JSON.parse(await p.inputValue("#editor"));
  local[0].label = "미저장 테스트";
  await p.fill("#editor", JSON.stringify(local));
  await bring.click();
  await dialog.locator(".diff-counts").waitFor();
  await dialog.locator("[data-cancel]").click();
  assert.equal(
    JSON.parse(await p.inputValue("#editor"))[0].label,
    "미저장 테스트",
  );
  await bring.click();
  await dialog.locator("[data-confirm]").click();
  assert.notEqual(
    JSON.parse(await p.inputValue("#editor"))[0].label,
    "미저장 테스트",
  );
  await call("editor", { id, enabled: false });
  await p.getByText("개발 모드 시작").waitFor();
  const valid = JSON.parse(await p.inputValue("#editor"));
  await p.fill(
    "#editor",
    JSON.stringify([
      ...valid,
      { id: "bad", type: "unavailable-test-node", z: "main", wires: [] },
    ]),
  );
  await p.locator(".draft-diff > summary").click();
  await p.getByLabel("초안 비교 기준").selectOption("1");
  await p
    .locator(".draft-diff .diff-counts")
    .getByText("추가 1", { exact: true })
    .waitFor();
  await p.click("#deploy");
  await dialog.locator(".change-list summary").last().click();
  await dialog
    .locator("details[open]")
    .getByText("변경 후", { exact: true })
    .waitFor();
  await dialog.locator("[data-confirm]").click();
  await p
    .locator(".task-toast.warning")
    .getByText("플로우 배포 실패 · 자동 복원")
    .waitFor({ timeout: 30000 });
  await p.locator(".task-toast.warning button").click();
  await p.locator(".task-toast.warning").waitFor({ state: "hidden" });
  await p.getByText(/필수 노드 누락.*v1 복원 완료/).waitFor({ timeout: 30000 });
  assert.equal(await hello(), "Hello Flow");
  await p.locator("nav").getByText("개요", { exact: true }).click();
  await p.locator(".deploy-track li.rollback").waitFor();
  await p.locator(".resource-view").getByText("Agent 연결됨").waitFor();
  await p.locator(".chart svg").first().waitFor();
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  await p.getByRole("button", { name: "10분", exact: true }).click();
  await p.getByLabel("측정 시점").press("Home");
  await p.getByText(/^선택 [0-9]/).waitFor();
  await p.getByText("최신값", { exact: true }).click();
  await p.setViewportSize({ width: 1440, height: 1000 });
  await p.getByRole("button", { name: "1분", exact: true }).click();
  await p.locator(".resource-view .link").first().click();
  await p.getByText("배포 타임라인", { exact: true }).waitFor();
  assert.equal(await p.locator(".deploy-track li").count(), 2);
  await p.locator(".logbook .stream-live").waitFor();
  await p.locator(".log-lines code").first().waitFor();
  await p.screenshot({ path: "recordings/device-detail.png", fullPage: true });
  await p.locator(".theme-switch").click();
  await p.screenshot({
    path: "recordings/device-detail-dark.png",
    fullPage: true,
  });
  await p.setViewportSize({ width: 390, height: 860 });
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
});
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

test("모바일 등록 해제 확인과 취소", async (t) => {
  const env = {
    ...process.env,
    STATE: fs.mkdtempSync(".state-test-"),
    PORT: "43116",
    RED_PORT: "41880",
  };

  const server = spawn(process.execPath, ["server.mjs"], { env });
  let browser;
  t.after(async () => {
    await browser?.close();
    if (server.exitCode === null) {
      server.kill();
      await once(server, "exit");
    }
    await cleanup(env);
  });
  const url =
    "http://127.0.0.1:" + env.PORT + "/#" + (await testAdmin(server, env));
  assert.equal(
    (await fetch(url.split("#")[0] + "devices", { method: "POST" })).status,
    401,
  );
  browser = await chromium.launch({ channel: "chrome" });
  const p = await browser.newPage();
  p.setDefaultTimeout(13000);
  let release;
  const ready = new Promise((resolve) => {
    release = resolve;
  });
  await p.route(
    "**/overview",
    async (route) => {
      await ready;
      await route.continue();
    },
    { times: 1 },
  );
  await p.goto(url);
  try {
    await p.locator(".console-loading").waitFor();
  } finally {
    release();
  }
  await p.locator(".console-empty").first().waitFor();

  await p.click("#add");
  await p.fill("#name", "서울 테스트 01");
  await p.click("#register button");
  await p.waitForSelector("#cmd");
  await p.click("#close");
  const nav = (label) =>
    p.locator("nav").getByText(label, { exact: true }).click();
  await nav("인스턴스");
  const table = p.getByRole("table", { name: "인스턴스" });
  await table.getByText("연결 대기 중").waitFor();
  await p.getByPlaceholder("장치, 앱, 그룹, 태그 검색").fill("부산");
  await p.getByText("조건 초기화").click();
  await table.waitFor();
  await p.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  await nav("감사 기록");
  await p.locator(".console-table tbody tr").first().waitFor();
  await nav("플로우");

  await p.fill("#editor", "{");
  await p.click("#deploy");
  await p
    .locator(".task-toast.error")
    .getByText("JSON 문법을 확인하세요.")
    .waitFor();
  await p.locator(".task-toast.error button").click();
  await p.locator("nav").getByText("설정", { exact: true }).click();
  await p.getByText("원격 장치 등록 해제").click();
  await p.getByRole("button", { name: "등록 해제", exact: true }).click();
  const modal = p.locator(".action-dialog");
  const submit = modal.locator("[data-confirm]");
  await modal.locator("input").fill("서울");
  assert.ok(await submit.isDisabled());
  await modal.locator("input").fill("서울 테스트 01");
  assert.ok(await submit.isEnabled());
  assert.ok(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await modal.locator("[data-cancel]").click();
  await modal.waitFor({ state: "hidden" });
  assert.ok(await p.getByText("원격 장치 등록 해제").isVisible());
  await p.click("#add");
  await p.fill("#name", "서울 테스트 02");
  await p.click("#register button");
  await p.waitForSelector("#cmd");
  await p.click("#close");
  await p.getByLabel("배포 대상", { exact: true }).selectOption({ index: 1 });
  await p.getByText("예약 배포", { exact: true }).click();
  await p.locator('input[type="datetime-local"]').fill("2099-01-01T12:00");
  await p
    .locator(".flow-studio")
    .getByRole("button", { name: "배포 예약", exact: true })
    .click();
  const target = modal.getByLabel("검토 장치");
  await target.waitFor();
  assert.equal(await target.locator("option").count(), 2);
  await target.selectOption({ index: 1 });
  assert.ok(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await modal.locator("[data-cancel]").click();
});
