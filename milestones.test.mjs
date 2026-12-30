import { testAdmin } from "./test-admin.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { hash, token } from "./fleet.mjs";
import { connect } from "./storage.mjs";
test(
  "M1 화면 및 M2 사용자·배포 예약·상태 동기화",
  { timeout: 70000 },
  async (t) => {
    const env = {
      ...process.env,
      PORT: "43103",
      STATE: fs.mkdtempSync(".state-test-"),
    };
    let server, browser, admin;
    const start = async () => {
      server = spawn(process.execPath, ["server.mjs"], {
        env,
        stdio: ["ignore", "pipe", "inherit"],
      });
      admin = await testAdmin(server, env);
    };
    const stop = async () => {
      if (server?.exitCode === null) {
        server.kill();
        await once(server, "exit");
      }
    };
    t.after(async () => {
      await browser?.close();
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
    await start();
    const url = "http://127.0.0.1:43103/";
    const post = async (route, input = {}, key = admin, code = 200) => {
      const res = await fetch(url + route, {
        method: "POST",
        headers: { Authorization: "Bearer " + key },
        body: JSON.stringify(input),
      });
      const result = await res.json();
      assert.equal(res.status, code, route + " " + result.error);
      return result;
    };
    const team = "기본 팀";
    const { id, secret } = await post("register", {
      name: "검증장치",
      app: "전력망",
    });
    const temp = await post("register", { name: "remove-test" });
    await post(
      "retire",
      { id: temp.id, name: "wrong", expected: 1 },
      admin,
      409,
    );
    await post("retire", { id: temp.id, name: "remove-test", expected: 1 });
    await post("sync", { report: { status: "ok" } }, temp.secret, 401);
    const credentials = { login: "operator", password: token() };
    await post("account", {
      name: "점검자",
      role: "operator",
      project: "전력망",
      team,
      ...credentials,
    });
    const user = (await post("overview")).users[0];
    let key = (await post("login", credentials)).secret;
    await post("member", {
      id: user.id,
      name: "검증",
      project: "전력망",
      role: "viewer",
    });
    await post("overview", {}, key, 401);
    key = (await post("login", credentials)).secret;
    await post("command", { id, action: "start" }, key, 403);
    const password = token();
    await post("password", { current: credentials.password, password }, key);
    await post("overview", {}, key, 401);
    credentials.password = password;
    await post("member", {
      id: user.id,
      name: "검증",
      project: "전력망",
      role: "operator",
    });
    key = (await post("login", credentials)).secret;
    const flows = [{ type: "tab", id: "a", label: "before" }];
    const request = { id, flows, due: Date.now() + 900 };
    const cancelled = await post("schedule", request, key);
    await post("cancel", { id: cancelled.id }, key);
    const blocked = await post("schedule", request, key);
    await post("suspend", { id: user.id, suspended: true });
    await post("login", credentials, admin, 401);
    await post("overview", {}, key, 401);
    await wait(1700);
    const jobs = (await post("overview")).jobs;
    assert.equal(jobs.find((x) => x.id === cancelled.id).status, "cancelled");
    assert.equal(jobs.find((x) => x.id === blocked.id).status, "blocked");
    await post("suspend", { id: user.id, suspended: false });
    key = (await post("login", credentials)).secret;
    const job = await post(
      "schedule",
      { ...request, due: Date.now() + 1800 },
      key,
    );
    await post(
      "sync",
      {
        report: {
          cpu: 34,
          total: 1024,
          memory: 512,
          current: 0,
          status: "실행 중",
          generation: 1,
        },
      },
      secret,
    );
    await stop();
    await start();
    await wait(2800);
    const current = await post("overview", { focus: id });
    assert.equal(current.jobs.find((x) => x.id === job.id).status, "submitted");
    assert.equal(current.devices[0].versions.length, 1);
    assert.equal(current.devices[0].samples[0].ram, 50);
    const delta = await post("overview", {
      revision: current.revision,
      focus: id,
    });
    assert.ok(delta.updates && !JSON.stringify(delta).includes("flows"));
    await post(
      "command",
      { id, action: "restart", expected: { [id]: 1 } },
      admin,
      409,
    );
    const stale = await post("schedule", { ...request, due: Date.now() + 800 });
    await post("command", { id, action: "restart" });
    await wait(1500);
    assert.equal(
      (await post("overview")).jobs.find((x) => x.id === stale.id).status,
      "blocked",
    );
    await post("snapshot", {
      id,
      name: "변경본",
      flows: [{ ...flows[0], label: "after" }],
    });
    await post(
      "sync",
      {
        report: {
          cpu: 34,
          total: 1024,
          memory: 512,
          current: 1,
          status: "실행 중",
          generation: 3,
          logs: ["[info] ok", "[warn] abc"],
        },
      },
      secret,
    );
    browser = await chromium.launch({ channel: "chrome" });
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(6500);
    await page.goto(url);
    await page.locator("input[name=login]").fill(credentials.login);
    await page.locator("input[name=password]").fill(credentials.password);
    await page.getByRole("button", { name: "로그인" }).click();
    await page.getByRole("button", { name: "로그아웃" }).click();
    await page.locator("input[name=login]").waitFor();
    await page.waitForTimeout(2200);
    assert.equal(
      await page.evaluate(() => sessionStorage.getItem("key")),
      null,
    );
    await page.goto(url + "#" + admin);
    await page.reload();
    const nav = (label) =>
      page.locator("nav").getByText(label, { exact: true }).click();
    await nav("인스턴스");
    await page.getByRole("button", { name: "검증장치", exact: true }).click();
    await page.getByText("리소스 추이").waitFor();
    await page.locator(".chart svg").first().waitFor();
    await nav("라이브러리");
    await page.getByText(/수정 1/).waitFor();
    await nav("운영 로그");
    await page.getByPlaceholder("로그 검색").fill("abc");
    await page.waitForFunction(() => {
      const rows = document.querySelectorAll('[aria-label="수집된 로그"] code');
      return rows.length === 1 && rows[0].textContent === "[warn] abc";
    });
    await nav("팀 관리");
    await page.locator("details:not(.rail-group) summary").first().click();
    await page.getByText("세션 종료", { exact: true }).click();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const menu=page.locator(width===390?"nav option":"nav button");
      await menu.first().waitFor({state:"attached"});
      for (const button of await menu.all()) {
        if(width===390)await page.getByLabel("화면 이동").selectOption({label:await button.textContent()});
        else await button.click();
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          width + " " + (await button.innerText()),
        );
      }
    }
    assert.deepEqual(errors, []);
  },
);
