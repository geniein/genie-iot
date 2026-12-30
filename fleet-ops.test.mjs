import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { testAdmin } from "./test-admin.mjs";
import { hash } from "./fleet.mjs";
import { connect } from "./storage.mjs";
import { command, sync } from "./software.mjs";
import { targetList } from "./device-groups.mjs";

test("M54·55 동적 배포 대상 검증 및 현재·목표·복원 버전 보호", () => {
  const team = "A",
    user = { role: "admin" };
  const devices = ["m54a", "m54b"].map((id) => ({
    team,
    id,
    generation: 1,
    tags: ["A"],
  }));
  const db = {
    teams: [team],
    devices,
    audit: [],
    catalog: [
      { team, id: "group", kind: "device-group", tags: ["A"] },
      ...["1", "2", "3"].map((id) => ({
        id,
        kind: "software",
        app: "demo",
        team,
        approved: true,
        version: id,
        arch: "arm64",
        runtime: "node",
        payload: '{"size":100,"sha256":"dummy"}',
      })),
    ],
  };
  for (const d of devices)
    sync(db, d, {
      entries: { arch: "arm64", allowed: ["demo/node"], reports: [] },
    });
  const deploy = {
    action: "deploy",
    team,
    id: "1",
    dynamic: "group",
    targets: targetList(devices),
  };
  devices[1].tags = [];
  assert.throws(() => command(db, user, deploy), /변경/);
  devices[1].tags = ["A"];
  command(db, user, deploy);
  const plans = db.catalog.filter((x) => x.kind === "software-plan");
  assert.equal(plans.length, 2);
  assert.ok(plans[1].waiting);
  Object.assign(plans[0], { current: "2", previous: "3" });
  for (const id of ["1", "2", "3"])
    assert.throws(
      () => command(db, user, { team, id, action: "archive" }),
      /복구/,
    );
});
test(
  "M53–55 Chrome 알림 정책, 동적 그룹, 서명 저장소와 파일 정리",
  { timeout: 80000 },
  async (t) => {
    const dir = fs.mkdtempSync(".state-test-admin-"),
      schema = "flow_" + hash(path.resolve(dir)).slice(0, 20);
    const env = {
      ...process.env,
      PORT: "43555",
      STATE: dir,
      FLOW_ALERT_FILE: dir + "/alerts",
      FLOW_SOFTWARE_PUBLIC_KEY: dir + "/public",
    };
    const team = "기본 팀",
      base = "http://127.0.0.1:" + env.PORT + "/";
    const received = [];
    const sink = http.createServer(async (req, res) => {
      let data = "";
      for await (const chunk of req) data += chunk;
      received.push(JSON.parse(data));
      res.end("ok");
    });
    sink.listen(0, "127.0.0.1");
    await once(sink, "listening");
    fs.writeFileSync(
      env.FLOW_ALERT_FILE,
      JSON.stringify([
        {
          id: "local",
          type: "webhook",
          team,
          minimum: "warning",
          delayMinutes: 0,
          url: "http://127.0.0.1:" + sink.address().port + "/private",
        },
      ]),
    );
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    fs.writeFileSync(
      env.FLOW_SOFTWARE_PUBLIC_KEY,
      publicKey.export({ type: "spki", format: "pem" }),
    );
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
      sink.close();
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
    const sw = (action, body = {}, code) =>
      post("software", { action, ...body }, code);
    const notify = (action, body = {}, code) =>
      post("notifications", { action, ...body }, code);
    const d = await post("register", { name: "울산 센서", group: "A" });
    await post("register", { name: "부산 센서", group: "B" });
    const guest = (await post("invite", { name: "viewer", role: "viewer" }))
      .secret;
    for (const route of ["device-groups", "notifications", "software"])
      await post(route, { action: "list" }, 403, guest);
    const until = async (fn) => {
      for (let i = 0; i < 65; i++) {
        if (await fn()) return;
        await wait(250);
      }
      throw Error(String(fn));
    };
    browser = await chromium.launch({ channel: "chrome" });
    const page = await browser.newPage({
      viewport: { width: 1440, height: 970 },
    });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const nav = (name) =>
      page.locator("nav").getByText(name, { exact: true }).click();
    const click = (name) =>
      page.getByRole("button", { name, exact: true }).click();
    const confirm = () => page.locator("[data-confirm]").click();
    const shot = async (name) => {
      await page.locator(".task-toast").first().waitFor({ state: "hidden" });
      await page.screenshot({
        fullPage: true,
        path: "recordings/" + name + ".png",
      });
      await page.setViewportSize({ width: 390, height: 850 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        name,
      );
      await page.setViewportSize({ width: 1440, height: 970 });
    };
    await page.goto(base + "#" + admin);
    await nav("모니터링");
    await click("채널 정책 및 이력");
    await page.getByLabel("발송 제어").selectOption("15");
    await page.locator('.notify-center input[value="cpu"]').check();
    await click("알림 정책 저장");
    await confirm();
    await until(
      async () => (await notify("list")).channels[0].until > Date.now(),
    );
    assert.ok(!JSON.stringify(await notify("list")).includes("private"));
    await sql.query(
      "INSERT INTO " +
        schema +
        ".incidents(id,instance,kind,message,opened) VALUES ('test',$1,'cpu','CPU',1),('ignore',$1,'disk','disk',1)",
      [d.id],
    );
    await sql.query(
      "INSERT INTO " +
        schema +
        ".notification_log(incident,channel,phase,attempts,due) VALUES ('test','local','open',4,1)",
    );
    await notify(
      "retry",
      { channel: "local", incident: "test", phase: "open" },
      409,
    );
    await notify("policy", {
      revision: 1,
      channel: "local",
      project: "",
      minutes: 0,
      kinds: ["cpu"],
    });
    await notify("retry", {
      channel: "local",
      incident: "test",
      phase: "open",
    });
    await notify(
      "retry",
      { channel: "local", incident: "test", phase: "open" },
      409,
    );
    await until(() => received.length);
    assert.equal(received[0].kind, "cpu");
    await click("접기");
    await click("채널 정책 및 이력");
    await page.getByText(/발송 완료 · 시도/).waitFor();
    await shot("notification-center");
    await nav("인스턴스");
    await page.locator(".group-tools summary").click();
    await page.getByLabel("태그 편집 장치").selectOption(d.id);
    await page.locator('input[name="tags"]').fill("울산, 냉각");
    await click("태그 저장");
    await until(
      async () =>
        (await post("devices")).find((x) => x.id === d.id).tags?.length === 2,
    );
    await page.getByLabel("동적 그룹 이름").fill("냉각 설비");
    await page.getByLabel("필수 태그").fill("냉각");
    await click("동적 그룹 저장");
    await page.getByText("냉각 설비 · 1대").waitFor();
    await shot("device-groups");
    const rule = (await post("overview")).catalog.find(
      (x) => x.kind === "device-group",
    );
    await post(
      "device-groups",
      { action: "stop", id: rule.id, targets: [] },
      409,
    );
    await page
      .locator(".group-tools")
      .getByRole("button", { name: "중지", exact: true })
      .click();
    await confirm();
    await until(
      async () => !(await post("devices")).find((x) => x.id === d.id).running,
    );
    assert.ok((await post("devices")).find((x) => x.id !== d.id).running);
    const bundle = (version, size) => {
      const b = Buffer.alloc(size, 32);
      const manifest = {
        format: "flow-linux-v1",
        app: "logger",
        version,
        runtime: "node",
        arch: process.arch,
        sha256: hash(b),
        size,
      };
      return {
        manifest,
        data: b.toString("base64"),
        signature: sign(
          null,
          Buffer.from(JSON.stringify(manifest)),
          privateKey,
        ).toString("base64"),
      };
    };
    await sw("policy", { revision: 0, keep: 1, quota: 1 });
    const ids = [];
    for (const n of [1, 2, 3])
      ids.push((await sw("upload", { bundle: bundle(n + ".0.0", 180000) })).id);
    await sw("upload", { bundle: bundle("4.0.0", 600000) }, 409);
    await sw("pin", { id: ids[1] });
    const old = (await sw("list")).packages.filter((x) => x.candidate);
    assert.deepEqual(
      old.map((x) => x.id),
      [ids[0]],
    );
    await sw("archive-old", { ids: [ids[1]] }, 409);
    await nav("소프트웨어");
    await page.getByText(/정리 후보 확인/).click();
    await shot("package-repository");
    await click("후보 일괄 보관");
    await confirm();
    await until(async () => (await sw("list")).policy.archivedBytes === 180000);
    const archived = (await sw("list")).packages.find((x) => x.archived);
    await sw("restore-package", {
      id: archived.id,
      archived: archived.archived,
    });
    await sw("archive", { id: ids[0] });
    const check = (await sw("list")).packages.find((x) => x.archived);
    await sw("purge", { id: check.id, archived: 0 }, 409);
    await sw("purge", { id: check.id, archived: check.archived });
    const second = (await post("devices")).find((x) => x.id !== d.id);
    await post("device-groups", {
      action: "tags",
      id: second.id,
      tags: ["부산"],
      previous: [],
    });
    await browser.close();
    browser = null;
    await stop();
    await start();
    const after = (await post("devices")).find((x) => x.id === second.id);
    assert.deepEqual(after.tags, ["부산"]);
    assert.equal(after.generation, second.generation);
    assert.equal((await sw("list")).policy.used, 360000);
    assert.equal((await notify("list")).channels[0].revision, 2);
    assert.equal(
      (await post("devices")).find((x) => x.id === d.id).tags.length,
      2,
    );
    await until(() => !fs.existsSync(dir + "/software/" + ids[0]));
    assert.ok(fs.existsSync(dir + "/software/" + ids[1]));
    assert.equal(received.length, 1);
    assert.deepEqual(errors, []);
  },
);
