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
import { enroll } from "./agent/enroll.mjs";
import { chromium } from "playwright-core";
async function stop(p) {
  if (p?.exitCode === null && !p.signalCode) {
    p.kill();
    await once(p, "exit");
  }
}
test(
  "M14 원격 자격 증명, context, 파일 복원 및 보존",
  { timeout: 90000 },
  async (t) => {
    const dir = fs.mkdtempSync(".state-test-"),
      host = "127.0.0.1",
      team = "기본 팀";
    const env = {
      ...process.env,
      STATE: dir,
      FLOW_BACKUP_KEY_FILE: dir + "/key",
      PORT: "43279",
      FLOW_PKI_DIR: dir + "/ca",
      MQTT_BIND: host,
      MQTT_TLS_PORT: "46311",
      EDITOR_TLS_PORT: "46312",
    };
    fs.writeFileSync(dir + "/key", randomBytes(32));
    initializePKI(env.FLOW_PKI_DIR, host);
    let server = spawn(process.execPath, ["server.mjs"], {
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
    const first = prepare("first"),
      other = prepare("other");
    await call("overview-events", {}, 401, "invalid");
    const abort = new AbortController();
    const stream = await fetch(base + "overview-events", {
      method: "POST",
      headers: { authorization: "Bearer " + admin },
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]),
    });
    assert.match(stream.headers.get("content-type"), /event-stream/);
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    assert.match((await reader.read()).value, /ready/);
    const invite = await send("invite", { name: "압축기 A" });
    assert.match((await reader.read()).value, /change/);
    abort.abort();
    const enrollAt = (dest, code) =>
      enroll(dest, host, +env.EDITOR_TLS_PORT, code, !code);
    const a = await enrollAt(first, invite.code);
    await assert.rejects(enrollAt(other, invite.code));
    const secret = fs.readFileSync(first + "/device.token", "utf8");
    await call("sync", { report: { status: "running" } }, 401, secret);
    await stop(server);
    const db = await connect();
    await db.query(
      "UPDATE flow_" +
        hash(path.resolve(dir)).slice(0, 20) +
        ".instances SET settings=jsonb_set(settings,'{identity,expires}',to_jsonb($1::bigint)) WHERE id=$2",
      [Date.now() + 86400000, a.id],
    );
    await db.end();
    server = spawn(process.execPath, ["server.mjs"], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    await testAdmin(server, env);
    const id = a.id;
    const root = dir + "/" + secret.slice(0, 16);
    const agent = spawn("agent/target/debug/flow-agent", [], {
      stdio: "inherit",
      env: {
        ...env,
        MQTT_HOST: host,
        MQTT_CA: first + "/ca.pem",
        DEVICE_TOKEN_FILE: first + "/device.token",
        DEVICE_CERT: first + "/device.pem",
        DEVICE_KEY: first + "/device.key",
        RED_PORT: "42188",
      },
    });
    agents.push(agent);
    const d = await until(id, (x) => x.pendingApproval && x.online);
    await call("approve-device", { id, expected: d.generation });
    await until(
      id,
      (x) => x.identity.fingerprint !== a.fingerprint && x.online,
    );
    await call("command", {
      id,
      action: "deploy",
      flows: [{ type: "tab", id: "line", label: "packing" }],
    });
    await until(id, (x) => x.versions[0]?.outcome === "success");
    await call("command", { id, action: "stop" });
    const off = await until(
      id,
      (x) => x.status === "중지됨" && x.applied === x.generation,
    );
    const runtime = root + "/.config.runtime.json";
    const credentials = root + "/flows_cred.json";
    const cfg = JSON.parse(fs.readFileSync(runtime));
    const init = () =>
      red.init({
        log: { debug() {}, warn() {}, _: (x) => x },
        settings: {
          get: (k) => cfg[k],
          set: async (k, v) => {
            cfg[k] = v;
          },
        },
      });
    init();
    await red.load({});
    await red.add("line", { password: "local-fixture" });
    fs.writeFileSync(runtime, JSON.stringify(cfg));
    fs.writeFileSync(credentials, JSON.stringify(await red.export()));
    for (const f of ["context/global", "user-files/recipes"])
      fs.mkdirSync(root + "/" + f, { recursive: true });
    fs.writeFileSync(root + "/context/global/global.json", '{"counter":19}');
    fs.writeFileSync(
      root + "/user-files/recipes/test.bin",
      "flow-data-fixture",
    );
    const action = (action, extra = {}) =>
      call("vault", { id, team, expected: off.generation, action, ...extra });
    const list = async () =>
      (await call("overview")).catalog.filter((b) => b.kind === "archive");
    await action("schedule", { hours: 1, keep: 1 });
    await until(id, (x) => x.lastTransfer?.success);
    const initial = (await list())[0];
    await action("capture");
    await until(id, (x) => !x.transfer);
    const [backup, ...older] = await list();
    assert.equal(older.length, 0);
    assert.notEqual(initial.id, backup.id);
    if (process.env.CAPTURE) {
      browser = await chromium.launch({ channel: "chrome" });
      const page = await browser.newPage({
        viewport: { width: 1440, height: 990 },
      });
      page.setDefaultTimeout(8000);
      await page.goto(base + "#" + admin);
      await page.locator("nav").getByText("인프라 운영").click();
      await page.getByText("암호화 백업", { exact: true }).click();
      await page.getByText("무결성 검증", { exact: true }).click();
      await page.getByText(/무결성 검증 완료/).waitFor();
      await page.screenshot({ path: "recordings/m14/vault.png" });
      await page.setViewportSize({ width: 390, height: 900 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await browser.close();
      browser = null;
    } else await action("verify", { archive: backup.id });
    await stop(server);
    server = spawn(process.execPath, ["server.mjs"], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    await testAdmin(server, env);
    const again = await until(
      id,
      (x) => x.online && x.applied === off.generation,
    );
    assert.equal(again.backupPolicy.keep, 1);
    assert.notEqual(again.identity.fingerprint, a.fingerprint);
    const sql = await connect();
    const table =
      "flow_" + hash(path.resolve(dir)).slice(0, 20) + ".encrypted_archives";
    const rows = (await sql.query("select * from " + table)).rows;
    await sql.end();
    assert.equal(rows.length, 1);
    assert.ok(!rows[0].sealed.includes("flow-data-fixture"));
    fs.rmSync(credentials);
    fs.rmSync(runtime);
    fs.rmSync(root + "/context", { recursive: true });
    fs.writeFileSync(root + "/user-files/recipes/test.bin", "changed");
    await action("restore", { archive: backup.id });
    await until(id, (x) => x.versions[1]?.outcome === "success");
    assert.equal(
      fs.readFileSync(root + "/user-files/recipes/test.bin", "utf8"),
      "flow-data-fixture",
    );
    assert.equal(
      JSON.parse(fs.readFileSync(root + "/context/global/global.json")).counter,
      19,
    );
    Object.assign(cfg, JSON.parse(fs.readFileSync(runtime)));
    init();
    await red.load(JSON.parse(fs.readFileSync(credentials)));
    assert.equal(red.get("line").password, "local-fixture");
    assert.ok(backup.verified);
    const invite2 = await send("invite", { name: "압축기 B" });
    const second = await enrollAt(other, invite2.code);
    const token2 = fs.readFileSync(other + "/device.token", "utf8");
    const agent2 = spawn("agent/target/debug/flow-agent", [], {
      stdio: "inherit",
      env: {
        ...env,
        MQTT_HOST: host,
        MQTT_CA: other + "/ca.pem",
        DEVICE_TOKEN_FILE: other + "/device.token",
        DEVICE_CERT: other + "/device.pem",
        DEVICE_KEY: other + "/device.key",
        RED_PORT: "42189",
        FLOW_LOCAL_PORT: "42190",
      },
    });
    agents.push(agent2);
    const pending = await until(
      second.id,
      (x) => x.pendingApproval && x.online,
    );
    await call("approve-device", {
      id: second.id,
      expected: pending.generation,
    });
    await until(
      second.id,
      (x) => x.status === "실행 중" && x.applied === x.generation,
    );
    await call("command", { id: second.id, action: "stop" });
    const target = await until(
      second.id,
      (x) => x.status === "중지됨" && x.applied === x.generation,
    );
    const restoreNew = async (status = 200) =>
      call(
        "vault",
        {
          id: second.id,
          team,
          expected: target.generation,
          sourceId: id,
          sourceGeneration: (await get(id)).generation,
          archive: backup.id,
          action: "restore-new",
        },
        status,
      );
    await restoreNew(409);
    await call("command", { id, action: "stop" });
    await until(id, (x) => x.status === "중지됨" && x.applied === x.generation);
    await restoreNew();
    const result = await until(
      second.id,
      (x) => x.versions[0]?.outcome === "success",
    );
    assert.equal(result.identity.fingerprint, target.identity.fingerprint);
    assert.equal(
      fs.readFileSync(
        dir + "/" + token2.slice(0, 16) + "/user-files/recipes/test.bin",
        "utf8",
      ),
      "flow-data-fixture",
    );
    assert.equal((await get(id)).running, false);
    await restoreNew(409);
    t.diagnostic("M74 SSE 변경 수신, M76 독립 인증서 신규 장치 복원 성공");
  },
);
import red from "./agent/runtime/node_modules/@node-red/runtime/lib/nodes/credentials.js";
import { randomBytes } from "node:crypto";
import { seal, open } from "./seal.mjs";
import { validate } from "./agent/archive.mjs";
test("M14 변조, 키 혼동, 경로 이탈 거부", () => {
  const key = randomBytes(32),
    blob = seal(key, "test", { v: 1 });
  assert.throws(() => open(randomBytes(32), "test", blob));
  assert.throws(() => open(key, "other", blob));
  blob[29] ^= 1;
  assert.throws(() => open(key, "test", blob));
  for (const k of [
    "context/../agent.lock",
    "user-files/../../ca.key",
    "settings.cjs",
  ])
    assert.throws(() => validate([[k, ""]]));
});
