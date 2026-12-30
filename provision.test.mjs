import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { testAdmin } from "./test-admin.mjs";
import { connect } from "./storage.mjs";
import { hash } from "./fleet.mjs";
import { initializePKI } from "./identity.mjs";
import { setup } from "./agent/installer/setup.mjs";
import { enroll } from "./agent/enroll.mjs";
import { chromium } from "playwright-core";
async function stop(p) {
  if (p?.exitCode === null && !p.signalCode) {
    p.kill();
    await once(p, "exit");
  }
}
test(
  "M13 일회성 등록, mTLS, 현장 연결, 장치 교체와 인증 폐기",
  { timeout: 90000 },
  async (t) => {
    const dir = fs.mkdtempSync(".state-test-"),
      host = "127.0.0.1",
      team = "기본 팀";
    const env = {
      ...process.env,
      STATE: dir,
      PORT: "43278",
      FLOW_PKI_DIR: dir + "/ca",
      MQTT_BIND: host,
      MQTT_TLS_PORT: "46301",
      EDITOR_TLS_PORT: "46302",
    };
    initializePKI(env.FLOW_PKI_DIR, host);
    const server = spawn(process.execPath, ["server.mjs"], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const agents = [],
      listeners = [];
    let browser;
    t.after(async () => {
      await browser?.close();
      for (const p of agents) await stop(p);
      for (const s of listeners) s.close();
      await stop(server);
      const sql = await connect();
      await sql.query(
        "DROP SCHEMA IF EXISTS flow_" +
          hash(path.resolve(dir)).slice(0, 20) +
          " CASCADE",
      );
      await sql.end();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const admin = await testAdmin(server, env);
    const base = "http://" + host + ":" + env.PORT + "/";
    async function call(route, body = {}, status = 200, key = admin) {
      const res = await fetch(base + route, {
        method: "POST",
        headers: { authorization: "Bearer " + key },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      assert.equal(res.status, status, route + " " + (data.error || ""));
      return data;
    }
    const get = async (id) => (await call("devices")).find((d) => d.id === id);
    const until = async (id, fn) => {
      let d;
      for (let i = 0; i < 100; i++) {
        d = await get(id);
        if (fn(d)) return d;
        await wait(250);
      }
      assert.fail(
        JSON.stringify([d?.status, d?.failure, d?.equipment, fn.toString()]),
      );
    };
    const config = { app: "압축 설비", group: "1라인", team };
    const send = (action, p = {}, status) =>
      call("provision", { ...config, action, ...p }, status);
    const prepare = (name) => {
      const dest = dir + "/" + name;
      fs.mkdirSync(dest);
      fs.copyFileSync(dir + "/ca/ca.pem", dest + "/ca.pem");
      return dest;
    };
    const root = prepare("first"),
      first = root + "/config",
      other = prepare("other");
    const invite = await send("invite", { name: "압축기 A" });
    const enrollAt = (dest, code) =>
      enroll(dest, host, +env.EDITOR_TLS_PORT, code, !code);
    await assert.rejects(setup(root, "bad/host", invite.code));
    assert.equal(invite.host, host);
    const a = await setup(
      root,
      "",
      "FP1:" + invite.host + ":" + invite.code,
      +env.EDITOR_TLS_PORT,
    );
    assert.equal(fs.readFileSync(first + "/host", "utf8"), host);
    await assert.rejects(setup(root, host, invite.code), { code: "EEXIST" });
    await assert.rejects(setup(other, host, invite.code, +env.EDITOR_TLS_PORT));
    assert.equal(fs.existsSync(other + "/config"), false);
    await assert.rejects(enrollAt(other, invite.code));
    const secret = fs.readFileSync(first + "/device.token", "utf8");
    await call("sync", { report: { status: "running" } }, 401, secret);
    const renewed = await enrollAt(first);
    assert.notEqual(a.fingerprint, renewed.fingerprint);
    const endpoints = [];
    for (const kind of ["MQTT", "PLC", "OPC UA", "Modbus TCP"]) {
      const s = net.createServer((c) => {
        c.on("error", () => {});
        c.once("data", (b) => {
          if (b[0] === 16) c.end(Buffer.from([32, 2, 0, 0]));
          if (b.toString("ascii", 0, 4) === "HELF")
            c.end(
              Buffer.concat([
                Buffer.from("ACKF"),
                Buffer.from([28, 0, 0, 0]),
                Buffer.alloc(20),
              ]),
            );
        });
      });
      s.listen(0, host);
      await once(s, "listening");
      listeners.push(s);
      endpoints.push({
        name: "설비 " + kind,
        kind,
        address: host + ":" + s.address().port,
      });
    }
    fs.writeFileSync(dir + "/field.json", JSON.stringify(endpoints));
    async function start(folder, id, port) {
      const p = spawn("agent/target/debug/flow-agent", [], {
        stdio: "inherit",
        env: {
          ...env,
          MQTT_HOST: host,
          MQTT_CA: folder + "/ca.pem",
          DEVICE_TOKEN_FILE: folder + "/device.token",
          DEVICE_CERT: folder + "/device.pem",
          DEVICE_KEY: folder + "/device.key",
          RED_PORT: "" + port,
          FIELD_CONFIG: dir + "/field.json",
        },
      });
      agents.push(p);
      const pending = await until(id, (d) => d.pendingApproval && d.online);
      await call("approve-device", { id, expected: pending.generation });
      await until(
        id,
        (d) => d.applied === d.generation && d.equipment?.length === 4,
      );
      return p;
    }
    const p = await start(first, a.id, 42180);
    const fleet = (action, params = {}, status = 200) =>
      call("fleet-admin", { ...config, action, ...params }, status);
    const { tickets } = await fleet("invites", { names: ["A-01", "A-02"] });
    assert.equal(new Set(tickets.map((t) => t.code)).size, 2);
    await fleet("invites", { names: ["A-03", "A-01"] }, 400);
    const overview = JSON.stringify(await call("overview"));
    assert.ok(
      !overview.includes("A-03") &&
        tickets.every((t) => !overview.includes(t.code)),
    );
    for (const t of tickets) await send("cancel", { id: t.id });
    const before = await get(a.id);
    await fleet("renew", { id: a.id, fingerprint: "stale" }, 400);
    await fleet("renew", {
      id: a.id,
      fingerprint: before.identity.fingerprint,
    });
    const rotated = await until(
      a.id,
      (x) =>
        x.identity.fingerprint !== before.identity.fingerprint &&
        !x.identity.pending,
    );
    const policy = await fleet("save", {
      name: "공장 기본",
      limit: 4,
      reserveMiB: 128,
      watchdog: false,
      watchdog5xx: false,
    });
    const apply = { id: policy.id, expected: { [a.id]: rotated.generation } };
    await fleet("apply", apply);
    await fleet("apply", apply, 400);
    const d = await until(
      a.id,
      (x) => x.restartLimit === 4 && x.applied === x.generation,
    );
    t.diagnostic(
      "M77 일괄 발급, 중복 차단, 그룹 정책 적용 및 M78 실제 장치 인증서 교체 완료",
    );
    assert.deepEqual(
      d.equipment.map((x) => x.state),
      ["connack", "tcp", "ack", "tcp"],
    );
    await call("editor", { id: a.id, enabled: true });
    await until(a.id, (row) => row.editing && row.applied === row.generation);
    let ticket;
    for (let i = 0; i < 35 && !ticket; i++) {
      const res = await fetch(base + "editor-ticket", {
        method: "POST",
        headers: { authorization: "Bearer " + admin },
        body: JSON.stringify({ id: a.id }),
      });
      if (res.ok) ticket = await res.json();
      else await wait(200);
    }
    assert.ok(ticket?.url);
    await call("editor", { id: a.id, enabled: false });
    const normal = await until(
      a.id,
      (x) => !x.editing && x.applied === x.generation,
    );
    const expected = { [a.id]: normal.generation };
    await send("environment", { expected, patch: { FLOW_PLANT: "A" } });
    await send("environment", { expected, patch: { FLOW_PLANT: "B" } }, 409);
    await call("command", {
      id: a.id,
      action: "deploy",
      flows: [{ type: "tab", id: "plant", label: "압축기" }],
    });
    const source = await until(
      a.id,
      (d) => d.versions[0]?.outcome === "success",
    );
    await call("monitor", {
      id: a.id,
      cpu: 75,
      ram: 83,
      disk: 88,
      path: "",
      factory: "창원",
      line: "L1",
      equipment: "압축기",
    });
    const { id: backup } = await call("lifecycle", {
      team,
      id: a.id,
      expected: source.generation,
      action: "backup",
    });
    await stop(p);
    const second = await send("invite", { name: "압축기 B" });
    const b = await enrollAt(other, second.code);
    await start(other, b.id, 42181);
    const next = await get(b.id);
    const restore = {
      id: b.id,
      backup,
      expected: next.generation,
      previous: source.generation,
    };
    await send("replace", restore, 409);
    if (process.env.M79_BROWSER) {
      browser = await chromium.launch({ channel: "chrome" });
      const page = await browser.newPage({
        viewport: { width: 1440, height: 1080 },
      });
      page.setDefaultTimeout(8000);
      await page.goto(base + "#" + admin);
      await page.locator("nav").getByText("인프라 운영").click();
      await page.getByText("일괄 등록 및 보안", { exact: true }).click();
      await page.getByRole("heading", { name: "장치 인증서" }).waitFor();
      await page.screenshot({
        path: "recordings/fleet-admin.png",
        fullPage: true,
      });
      await page.setViewportSize({ width: 390, height: 900 });
      await page.evaluate(
        () => (document.documentElement.dataset.theme = "dark"),
      );
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await page.screenshot({
        path: "recordings/fleet-admin-dark.png",
        fullPage: true,
      });
      await page.locator(".fleet-box input[name=app]").fill("압축 설비");
      await page.locator(".fleet-box input[name=group]").fill("시험 그룹");
      await page.locator(".fleet-box textarea").fill("Line-A-01\nLine-A-02");
      await page.getByRole("button",{name:"등록 코드 일괄 발급"}).click();
      await page.locator("dialog button").getByText("발급",{exact:true}).click();
      await page.locator(".fleet-box summary").first().click();
      await page.getByRole("button",{name:"설치 키 복사",exact:true}).waitFor();
      assert.equal(await page.locator(".fleet-box code").count(),0);
      await page.getByRole("button",{name:"모든 코드 숨기기"}).click();
      await browser.close();
      browser = null;
    }
    if (process.env.CAPTURE) {
      browser = await chromium.launch({ channel: "chrome" });
      const page = await browser.newPage({
        viewport: { width: 1440, height: 1080 },
      });
      page.setDefaultTimeout(6000);
      await page.goto(base + "#" + admin);
      await page.locator("nav").getByText("인프라 운영").click();
      await page.getByText("현장 장치 관리", { exact: true }).click();
      await page.getByText("등록 코드 발급", { exact: true }).first().waitFor();
      await page.getByLabel("인증 장치").selectOption(b.id);
      await page.screenshot({ path: "recordings/m13/provision.png" });
      await page.getByLabel("장치명", { exact: true }).fill("압축기 C");
      await page.getByText("등록 코드 발급", { exact: true }).click();
      await page.getByText("코드 숨기기").click();
      await page.getByText("코드 취소", { exact: true }).click();
      await page
        .locator("dialog button")
        .getByText("코드 취소", { exact: true })
        .click();
      await page
        .getByText("코드 취소", { exact: true })
        .waitFor({ state: "hidden" });
      await page.setViewportSize({ width: 390, height: 900 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    }
    await until(a.id, (d) => Date.now() - d.seen > 15100);
    await send("replace", restore);
    const result = await until(
      b.id,
      (d) => d.versions[0]?.outcome === "success",
    );
    assert.equal(result.env.FLOW_PLANT, "A");
    const { monitor } = (await call("overview")).devices.find(
      (x) => x.id === b.id,
    );
    assert.equal(monitor.factory, "창원");
    assert.equal(monitor.disk, 88);
    assert.ok((await get(a.id)).disabled);
    await assert.rejects(enrollAt(first));
    await send("revoke", {
      id: b.id,
      expected: result.generation,
      fingerprint: b.fingerprint,
    });
    await assert.rejects(enrollAt(other));
    await wait(2500);
    assert.equal((await get(b.id)).online, false);
  },
);

test("M13 그룹 변수 병합과 삭제, 권한 및 세대 충돌", async () => {
  const { provision } = await import("./provision.mjs");
  const db = {
    teams: ["A"],
    audit: [],
    devices: ["a", "b", "c"].map((id) => ({
      id,
      name: id,
      team: "A",
      app: "X",
      group: id === "c" ? "other" : "G",
      env: { FLOW_ID: id, FLOW_OLD: "Y" },
      generation: 3,
    })),
  };
  const req = {
    action: "environment",
    team: "A",
    app: "X",
    group: "G",
    expected: { a: 3, b: 3 },
    patch: { FLOW_NEW: "1", FLOW_OLD: null },
  };
  const admin = { role: "admin", name: "test" };
  assert.throws(() => provision(db, { role: "operator" }, req, new Map()), {
    code: 403,
  });
  assert.throws(
    () => provision(db, admin, { ...req, expected: { a: 3, b: 2 } }, new Map()),
    { code: 409 },
  );
  assert.throws(
    () => provision(db, admin, { ...req, patch: { PATH: "X" } }, new Map()),
    { code: 400 },
  );
  assert.equal(provision(db, admin, req, new Map()).count, 2);
  assert.deepEqual(
    db.devices.map((d) => d.env),
    [
      { FLOW_ID: "a", FLOW_NEW: "1" },
      { FLOW_ID: "b", FLOW_NEW: "1" },
      { FLOW_ID: "c", FLOW_OLD: "Y" },
    ],
  );
});
