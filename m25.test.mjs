import { otpCode } from "./auth.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { testAdmin } from "./test-admin.mjs";
import { tlsFixture } from "./tls-fixture.mjs";
import { connect } from "./storage.mjs";
import { hash, validate } from "./fleet.mjs";
import { policy } from "./operations.mjs";
import { digest, identity, entries, packProfile } from "./agent/offline.mjs";
import { chromium } from "playwright-core";
test("M22–23 invalid flow and duplicate TCP destination", () => {
  assert.throws(
    () => validate([{ id: "a", type: "tab", wires: [["absent"]] }]),
    /wires/,
  );
  const rule = { ip: "192.168.31.15", port: 502 };
  assert.throws(
    () => policy({ mode: "restricted", rules: [rule, rule] }),
    /중복/,
  );
});
function fixture(dir) {
  const write = (name, obj) =>
    fs.writeFileSync(dir + "/" + name, JSON.stringify(obj));
  write("package.json", {
    name: "test-edge-node",
    version: "1.0.0",
    license: "MIT",
    "node-red": { nodes: { demo: "demo.js" } },
  });
  fs.writeFileSync(
    dir + "/demo.js",
    'module.exports=RED=>RED.nodes.registerType("edge-test",function(c){RED.nodes.createNode(this,c)})',
  );
  execFileSync("npm", ["pack", "--offline", "--ignore-scripts"], {
    cwd: dir,
    stdio: "pipe",
  });
  const bytes = fs.readFileSync(dir + "/test-edge-node-1.0.0.tgz");
  const dep = {
    integrity: "sha512-" + digest(bytes, "sha512", "base64"),
    version: "1.0.0",
  };
  const pkg = { name: "fixture", dependencies: { "test-edge-node": "1.0.0" } };
  const lock = {
    lockfileVersion: 3,
    packages: { "": pkg, "node_modules/test-edge-node": dep },
  };
  const [{ file }] = entries(lock);
  dep.resolved = "file:" + file;
  fs.writeFileSync(dir + "/" + file, bytes);
  write("package.json", pkg);
  write("package-lock.json", lock);
  write("review.json", {
    created: new Date().toISOString(),
    audit: { high: 0, critical: 0, total: 0 },
    inventory: [
      {
        name: "test-edge-node",
        version: "1.0.0",
        license: "MIT",
        types: ["edge-test"],
      },
    ],
  });
  return packProfile(dir, identity(dir));
}
test(
  "M19.5–25 approval, TLS download, resource guards, deployment lock, encrypted restart and Chrome",
  { timeout: 105000 },
  async (t) => {
    const cwd = fs.mkdtempSync(path.resolve(".state-test-"));
    const schema = "flow_" + hash(cwd).slice(0, 20);
    const env = {
      ...process.env,
      ...tlsFixture(cwd),
      PORT: "43192",
      RED_PORT: "41992",
      MQTT_TLS_PORT: "48892",
      EDITOR_TLS_PORT: "49492",
      STATE: cwd,
      FLOW_ENV_KEY_FILE: cwd + "/env.key",
      FLOW_ALLOWED_LICENSES: "MIT",
    };
    fs.writeFileSync(env.FLOW_ENV_KEY_FILE, randomBytes(32), { mode: 0o600 });
    fs.mkdirSync(cwd + "/agent/profiles", { recursive: true });
    for (const file of ["public", "schema.sql"])
      fs.symlinkSync(path.resolve(file), cwd + "/" + file);
    let server, agent, admin, browser;
    const stop = async (p) => {
      if (p && p.exitCode === null && p.signalCode === null) {
        p.kill();
        await once(p, "exit");
      }
    };
    const start = async () => {
      server = spawn(process.execPath, [path.resolve("server.mjs")], {
        cwd,
        env,
        stdio: ["ignore", "pipe", "inherit"],
      });
      admin = await testAdmin(server, env);
    };
    const db = await connect();
    t.after(async () => {
      await browser?.close();
      await stop(agent);
      await stop(server);
      await db.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
      await db.end();
      fs.rmSync(cwd, { recursive: true, force: true });
    });
    const url = "http://127.0.0.1:" + env.PORT + "/";
    async function call(route, body = {}, status = 200, key = admin) {
      const r = await fetch(url + route, {
        method: "POST",
        headers: { Authorization: "Bearer " + key },
        body: JSON.stringify(body),
      });
      const json = await r.json();
      assert.equal(r.status, status, json.error);
      return json;
    }
    const bundle = fixture(cwd),
      name = bundle.name;
    await start();
    await call("packages", { action: "list" }, 403, "invalid");
    await call("packages", { action: "upload", bundle, name });
    assert.equal(
      (await call("packages", { action: "list" })).pending.length,
      1,
    );
    await call("packages", { action: "reject", name });
    assert.equal(
      (await call("packages", { action: "list" })).pending.length,
      0,
    );
    await call("packages", { action: "upload", bundle, name });
    await call("packages", { action: "approve", name });
    await assert.rejects(
      db.query("UPDATE " + schema + ".audit SET data=data WHERE false"),
      /append-only/,
    );
    const { id, secret } = await call("register", { name: "test-m25" });
    const flows = [
      {
        id: "http",
        type: "http in",
        url: "/health",
        method: "get",
        z: "a",
        wires: [["reply"]],
      },
      {
        id: "reply",
        type: "http response",
        z: "a",
        statusCode: "200",
        wires: [],
      },
      { id: "a", type: "tab", label: "M25" },
      { id: "n", type: "edge-test", z: "a", x: 50, y: 50, wires: [] },
    ];
    await call("settings", {
      id,
      name: "test-m25",
      app: "basic",
      group: "test",
      env: { FLOW_SAMPLE: "test-encrypted-value" },
    });
    await call("command", {
      id,
      action: "deploy",
      flows,
      healthPath: "/health",
      profile: name,
    });
    agent = spawn("agent/target/debug/flow-agent", [], {
      env: { ...env, DEVICE_TOKEN: secret },
      stdio: "inherit",
    });
    const until = async (fn) => {
      let d;
      for (let i = 0; i < 205; i++) {
        [d] = await call("devices");
        if (fn(d)) return d;
        await delay(250);
      }
      throw Error(d.failure || d.status || "no report");
    };
    const d = await until(
      (d) => d.packageInventory?.[0]?.name === "test-edge-node",
    );
    assert.ok(d.availableBytes > 0 && d.agentEvents.length);
    assert.ok(d.configCapable && d.extendedRecovery);
    const config = {
      id,
      name: "machine.json",
      action: "upload",
      file: { line: "A" },
    };
    await call("managed-config", { ...config, name: "../test.json" }, 400);
    const { digest: expected } = await call("managed-config", config);
    await until(
      (x) =>
        x.configDigest === expected && x.syncMs >= 0 && x.processSeconds >= 0,
    );
    await call("managed-config", config, 409);
    assert.equal(
      JSON.parse(
        fs.readFileSync(
          path.join(cwd, secret.slice(0, 16), "managed-config.json"),
        ),
      )["machine.json"].line,
      "A",
    );
    assert.deepEqual(
      (
        await call("managed-config", {
          ...config,
          action: "download",
          expected,
        })
      ).file,
      config.file,
    );
    assert.ok(
      !JSON.stringify(await call("overview")).includes("configPayload"),
    );
    const removed = await call("managed-config", {
      ...config,
      action: "remove",
      expected,
    });
    await until((x) => x.configDigest === removed.digest);
    await call(
      "command",
      {
        id,
        action: "deploy",
        flows: [...flows, { type: "function", id: "bad", func: "const =" }],
      },
      400,
    );
    assert.equal((await call("devices"))[0].generation, d.generation);
    assert.ok(
      fs.existsSync(
        cwd + "/" + secret.slice(0, 16) + "/approved/" + name + "/review.json",
      ),
    );
    const lock = {
      action: "lock",
      team: d.team,
      id,
      expected: d.generation,
      locked: true,
    };
    await call("lifecycle", lock);
    await call("command", { id, action: "deploy", flows }, 409);
    await call("editor", { id, password: "testing123" }, 409);
    await call("packages", { action: "revoke", name }, 409);
    const row = (
      await db.query("SELECT env,settings FROM " + schema + ".instances")
    ).rows[0];
    assert.equal(row.settings.deployLocked, true);
    assert.ok(row.env.$flowEnv);
    assert.ok(
      !JSON.stringify(
        (await db.query("SELECT metadata FROM " + schema + ".releases")).rows,
      ).includes("test-encrypted-value"),
    );
    await stop(server);
    await start();
    assert.equal(
      (await call("devices"))[0].env.FLOW_SAMPLE,
      "test-encrypted-value",
    );
    await call("lifecycle", { ...lock, locked: false });
    browser = await chromium.launch({ channel: "chrome" });
    const page = await browser.newPage({
      viewport: { width: 1360, height: 900 },
    });
    page.setDefaultTimeout(6000);
    await page.goto(url + "#" + admin);
    await page.getByRole("button", { name: "다크 모드" }).click();
    await page.locator("nav").getByText("인스턴스", { exact: true }).click();
    await page.locator("button.link", { hasText: "test-m25" }).first().click();
    await page
      .getByLabel("장치 설정 업로드")
      .setInputFiles({
        name: "line.json",
        mimeType: "application/json",
        buffer: Buffer.from('{"line":1}'),
      });
    await page.locator("[data-confirm]").click();
    await page.getByText("line.json", { exact: true }).waitFor();
    await page.getByText("동기화 완료", { exact: true }).waitFor();
    await page
      .getByText("장치 설정 파일", { exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({ path: "recordings/agent-config.png" });
    await page.locator("nav").getByText("인프라 운영", { exact: true }).click();
    await page
      .getByRole("button", { name: "패키지 관리", exact: true })
      .click();
    await page
      .getByText("test-edge-node@1.0.0", { exact: true })
      .first()
      .waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.theme),
      "dark",
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    await call("monitor", { id, cpu: 90, ram: 90, path: "/health" });
    await until(
      (x) =>
        x.online && x.probePath === "/health" && x.applied === x.generation,
    );
    await call("lifecycle", {
      ...lock,
      action: "recovery",
      reserveMiB: 1,
      watchdog: true,
      watchdog5xx: true,
      limit: 2,
    });
    const before = await until(
      (x) =>
        x.watchdog &&
        x.applied === x.generation &&
        x.runtimePid &&
        x.probeCode === 200,
    );
    if (process.platform !== "win32") {
      process.kill(before.runtimePid, "SIGSTOP");
      try {
        const after = await until(
          (x) =>
            x.runtimePid &&
            x.runtimePid !== before.runtimePid &&
            x.agentEvents.some((e) => e.kind === "watchdog") &&
            x.recovered,
        );
        assert.equal(after.current, 1);
      } finally {
        try {
          process.kill(before.runtimePid, "SIGCONT");
        } catch {}
      }
    }
    const ready = await until((x) => x.generation === x.applied && x.online);
    await call("lifecycle", {
      id,
      team: d.team,
      action: "autoBackup",
      enabled: true,
      expected: ready.generation,
    });
    await call("command", {
      id,
      action: "deploy",
      flows,
      healthPath: "/health",
      profile: name,
    });
    const overview = await call("overview");
    assert.ok(
      overview.catalog.some(
        (c) => c.automatic && c.sourceId === id && c.version === 1,
      ),
    );
    await until((x) => x.current === 2);
    await stop(server);
    const otpKey = randomBytes(20);
    env.FLOW_ADMIN_OTP_FILE = cwd + "/otp.key";
    fs.writeFileSync(env.FLOW_ADMIN_OTP_FILE, otpKey, { mode: 0o600 });
    await start();
    await call("overview", {}, 401);
    const { ticket } = await call("admin-ticket");
    const authPage = await browser.newPage();
    await authPage.goto(url + "#ticket=" + ticket);
    await authPage
      .getByPlaceholder("인증 앱의 6자리 번호")
      .waitFor({ timeout: 6000 });
    const code = otpCode(otpKey, Math.floor(Date.now() / 30000));
    await authPage.locator("input[name=otp]").fill(code);
    await authPage.getByRole("button", { name: "로그인", exact: true }).click();
    await authPage.locator("nav").waitFor({ timeout: 6000 });
    const retry = await call("admin-ticket");
    await call("exchange", { ticket: retry.ticket, otp: code }, 401);
    assert.equal(otpCode(Buffer.from("12345678901234567890"), 1), "287082");
  },
);
