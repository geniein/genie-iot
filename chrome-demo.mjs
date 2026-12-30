import { chromium } from "playwright-core";
import { testAdmin } from "./test-admin.mjs";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { connect } from "./storage.mjs";
import { hash } from "./fleet.mjs";
import assert from "node:assert/strict";
const env = {
  ...process.env,
  STATE: fs.mkdtempSync(".state-test-"),
  PORT: "43217",
};
const dir = path.resolve(
  "recordings",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
fs.mkdirSync(dir, { recursive: true });
const server = spawn(process.execPath, ["server.mjs"], {
  env,
  stdio: ["ignore", "pipe", "inherit"],
});
const url = "http://127.0.0.1:43217/";
let browser,
  p,
  ctx,
  video,
  ok = false;
const start = Date.now();
function log(...s) {
  console.log(Math.round((Date.now() - start) / 1000), ...s);
}
try {
  const key = await testAdmin(server, env);
  const api = async (route) =>
    (
      await fetch(url + route, {
        method: "POST",
        headers: { Authorization: "Bearer " + key },
      })
    ).json();
  const { ticket } = await api("admin-ticket");
  browser = await chromium.launch({
    channel: "chrome",
    headless: false,
    args: ["--window-position=10,30", "--window-size=1390,930"],
  });
  ctx = await browser.newContext({
    viewport: { width: 1360, height: 800 },
    recordVideo: { dir, size: { width: 1360, height: 800 } },
    locale: "ko-KR",
  });
  p = await ctx.newPage();
  video = p.video();
  p.setDefaultTimeout(14000);
  p.on("pageerror", (e) => log("page error", e.message));
  await p.goto(url + "#ticket=" + ticket);
  await p.bringToFront();
  await p.waitForSelector("#add");
  await p.evaluate(() => {
    const mark = document.createElement("div");
    mark.id = "demo-note";
    mark.style.cssText =
      "position:fixed;bottom:14px;left:50%;transform:translateX(-50%);background:#102c40f5;color:#fff;border-radius:10px;font:600 17px -apple-system,sans-serif;padding:13px 22px;white-space:nowrap;z-index:999999;pointer-events:none;box-shadow:0 4px 14px #0002";
    document.body.append(mark);
    document.addEventListener(
      "pointerdown",
      (e) => {
        const dot = document.createElement("span");
        dot.style.cssText =
          "position:fixed;pointer-events:none;left:" +
          (e.clientX - 16) +
          "px;top:" +
          (e.clientY - 16) +
          "px;width:32px;height:32px;border:3px solid #0aa9a0;border-radius:50%;z-index:999998";
        (document.querySelector("dialog[open]") || document.body).append(dot);
        dot.animate(
          [
            { transform: "scale(.4)", opacity: 1 },
            { transform: "scale(1.6)", opacity: 0 },
          ],
          650,
        ).onfinish = () => dot.remove();
      },
      true,
    );
  });
  const note = async (s) => {
    log(s);
    await p.locator("#demo-note").evaluate((el, s) => (el.textContent = s), s);
    await wait(1400);
  };
  const click = async (l) => {
    if (typeof l === "string") l = p.locator(l);
    await l.scrollIntoViewIfNeeded();
    await l.hover();
    await wait(380);
    await l.click();
    await wait(650);
  };
  const nav = async (label) => {
    await p.evaluate(() => window.scrollTo(0, 0));
    await click(p.locator("nav").getByText(label, { exact: true }));
  };
  const shot = async (name) =>
    p.screenshot({ path: dir + "/" + name + ".png" });
  const status = async (check) => {
    for (let i = 0; i < 85; i++) {
      const d = (await api("devices"))[0];
      if (d && check(d)) return d;
      await wait(500);
    }
    throw Error("Timeout " + check);
  };
  const response = async () => {
    const r = await fetch("http://127.0.0.1:42007/hello", {
      signal: AbortSignal.timeout(3000),
    });
    assert.equal(r.status, 200);
    assert.equal(await r.text(), "Hello Flow");
    log("verified HTTP 200");
  };
  await note("01   ·   로컬 테스트 환경에서 Docker 인스턴스 등록");
  await click("#add");
  for (const [k, v] of Object.entries({
    name: "서울 공장 · 01",
    app: "생산 라인",
    group: "테스트",
    port: "42007",
  })) {
    await p.locator("#register [name=" + k + "]").fill(v);
    await wait(370);
  }
  await p.selectOption("#register select[name=runtime]", "docker");
  await p.selectOption("#register select[name=size]", "medium");
  await wait(1600);
  await click("#register button");
  await note("02   ·   Rust Agent가 격리된 Node-RED 컨테이너를 시작합니다");
  await status((d) => d.status === "실행 중" && d.applied === d.generation);
  await p.getByText("● 실행 중").first().waitFor();
  const good = JSON.parse(await p.inputValue("#editor"));
  await p.getByPlaceholder("/health").fill("/hello");
  await note(
    "03   ·   GET /hello 플로우를 배포하고 실제 HTTP 응답을 확인합니다",
  );
  await click("#deploy");
  await wait(900);
  await shot("confirm-152");
  await click(".action-dialog [data-confirm]");
  await status((d) => d.versions[0]?.outcome === "success");
  await response();
  await p.getByText("적용 파일 v1", { exact: false }).first().waitFor();
  await note("v1 적용 성공   ·   GET /hello → 200 OK   ·   Hello Flow");
  await shot("01-deployed");
  await click(p.getByRole("button", { name: "스냅샷 저장" }));
  await p.fill("#snapshot #name", "정상 구성 v1");
  await wait(850);
  await click("#snapshot button");
  await note("04   ·   라이브러리에 정상 구성을 스냅샷으로 저장했습니다");
  await p.getByText("복원 배포", { exact: true }).first().waitFor();
  await nav("플로우");
  const bad = good.map((n) =>
    n.type === "http response" ? { ...n, statusCode: "503" } : n,
  );
  await p.fill("#editor", JSON.stringify(bad, null, 2));
  await p.locator("#editor").evaluate((e) => {
    e.focus();
    const i = e.value.indexOf('"503"');
    e.setSelectionRange(i, i + 5);
    e.scrollTop = e.scrollHeight;
  });
  await note(
    "05   ·   장애 시험   /   두 번째 배포에서 HTTP 503 응답을 설정합니다",
  );
  await click("#deploy");
  await wait(900);
  await shot("confirm-178");
  await click(".action-dialog [data-confirm]");
  await note(
    "Agent가 상태를 검사합니다. 실패하면 직전 정상 버전으로 복원합니다",
  );
  const failed = await status((d) => d.versions[1]?.outcome === "rollback");
  assert.match(failed.versions[1].reason, /503/);
  await response();
  await nav("배포 결과");
  await click(p.locator(".deliveries summary").first());
  await p
    .getByText(/HTTP 503/)
    .first()
    .waitFor();
  await note("06   ·   v2 실패 → v1 자동 복원   ·   GET /hello 재검증 200 OK");
  await shot("02-rollback");
  await wait(2300);
  await nav("모니터링");
  await note("07   ·   장애 알림 확인과 장치 상태 점검");
  const ack = p.getByText("알림 확인", { exact: true }).first();
  await ack.waitFor();
  await click(ack);
  await status((d) => d.failure);
  await p.getByText("확인됨", { exact: true }).first().waitFor();
  await shot("03-alert");
  await nav("라이브러리");
  await note("08   ·   저장한 스냅샷을 새 버전으로 복원 배포합니다");
  await click(p.getByRole("button", { name: "복원 배포" }).first());
  await wait(900);
  await shot("confirm-204");
  await click(".action-dialog [data-confirm]");
  await status((d) => d.versions[2]?.outcome === "success");
  await response();
  await wait(2100);
  await note(
    "v3 적용 성공   ·   자동 복원 이력과 새 배포 결과를 함께 확인합니다",
  );
  await shot("04-recovery");
  await nav("모니터링");
  await p.getByLabel("알림 필터").selectOption("closed");
  await p.getByText("해제", { exact: true }).first().waitFor();
  await note("09   ·   정상화 후 장애가 자동 해제됐습니다");
  await nav("인프라 운영");
  await note("10   ·   네트워크 정책과 런타임 스택 확인");
  await click(p.getByRole("button", { name: "스택 등록", exact: true }));
  await p
    .locator(".ops article .line p")
    .filter({ hasText: /Node-RED \d+\./ })
    .first()
    .waitFor();
  await wait(1300);
  await shot("05-runtime");
  await click(p.getByRole("button", { name: "Agent 릴리스", exact: true }));
  await note("관리 화면 둘러보기   ·   서명된 Agent 릴리스 등록");
  await click(p.getByRole("button", { name: "업데이트 캠페인", exact: true }));
  await note("관리 화면 둘러보기   ·   그룹별 업데이트와 유지보수 시간 설정");
  await nav("인스턴스");
  await click(
    p.getByRole("button", { name: "서울 공장 · 01", exact: true }).first(),
  );
  await p.getByText("리소스 추이").waitFor();
  await note("검증 완료   ·   Docker 배포, 장애 복원, 알림 해제, 스냅샷 복원");
  await shot("06-device");
  await wait(3500);
  ok = true;
} catch (e) {
  console.error(e.message);
  if (p) await p.screenshot({ path: dir + "/error.png" }).catch(() => {});
  process.exitCode = 1;
} finally {
  await ctx?.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (video)
    fs.renameSync(
      await video.path(),
      dir + "/" + (ok ? "demo" : "partial") + ".webm",
    );
  if (server.exitCode === null && server.signalCode === null) {
    server.kill();
    await once(server, "exit");
  }
  await wait(1800);
  const docker = (...args) => execFileSync("docker", args, { stdio: "ignore" });
  for (const id of fs
    .readdirSync(env.STATE)
    .filter((x) => /^[a-f0-9]{16}$/.test(x))) {
    const name = "fp-red-" + hash(path.resolve(env.STATE, id)).slice(0, 24);
    try {
      docker("rm", "-f", name);
    } catch {}
    try {
      docker("volume", "rm", name + "-data");
    } catch {}
  }
  const db = await connect();
  await db.query(
    "DROP SCHEMA IF EXISTS flow_" +
      hash(path.resolve(env.STATE)).slice(0, 20) +
      " CASCADE",
  );
  await db.end();
  fs.rmSync(env.STATE, { recursive: true, force: true });
  log(dir);
}
