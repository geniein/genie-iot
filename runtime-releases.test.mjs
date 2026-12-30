import { initializePKI } from "./identity.mjs";
import { setup } from "./agent/installer/setup.mjs";
import http from "node:http";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { testAdmin } from "./test-admin.mjs";
import { connect } from "./storage.mjs";
import { hash } from "./fleet.mjs";
import { prepare } from "./runtime-releases.mjs";
import { chromium } from "playwright-core";
test(
  "M27 공식 패키지 배포, HTTP 응답, 이전 런타임 복원",
  { timeout: 300000 },
  async (t) => {
    const pack = await prepare("5.0.12");
    const dir = fs.mkdtempSync(".state-test-m27-");
    const env = { ...process.env, STATE: dir, PORT: "43728" };
    const remote = process.env.M27_REMOTE === "1";
    if (remote) {
      initializePKI(dir + "/pki", "127.0.0.1");
      Object.assign(env, {
        FLOW_PKI_DIR: dir + "/pki",
        MQTT_BIND: "127.0.0.1",
        MQTT_TLS_PORT: "48728",
        EDITOR_TLS_PORT: "49728",
      });
    }
    const base = "http://127.0.0.1:43728/";
    const server = spawn(process.execPath, ["server.mjs"], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    let browser, agent;
    t.after(async () => {
      await browser?.close();
      if (agent && agent.exitCode === null && !agent.signalCode) {
        agent.kill();
        await once(agent, "exit");
      }
      if (server.exitCode === null && !server.signalCode) {
        server.kill();
        await once(server, "exit");
      }
      const db = await connect();
      try {
        await db.query(
          "DROP SCHEMA IF EXISTS flow_" +
            hash(path.resolve(dir)).slice(0, 20) +
            " CASCADE",
        );
      } finally {
        await db.end();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
    const admin = await testAdmin(server, env);
    async function api(route, body = {}, expected = 200) {
      const res = await fetch(base + route, {
        method: "POST",
        headers: { authorization: "Bearer " + admin },
        body: JSON.stringify(body),
      });
      const result = await res.json();
      assert.equal(res.status, expected, route + " " + result.error);
      return result;
    }
    const device = {
      team: "기본 팀",
      name: "M27 Edge",
      app: "실습",
      group: "테스트",
    };
    let id;
    if (remote) {
      const invite = await api("provision", { ...device, action: "invite" });
      fs.copyFileSync(dir + "/pki/ca.pem", dir + "/ca.pem");
      id = (await setup(dir, "127.0.0.1", invite.code, 49728)).id;
      const folder = path.resolve(dir, "config");
      const cwd = process.env.M27_PAYLOAD || process.cwd();
      agent = spawn(
        process.env.M27_PAYLOAD
          ? "agent/target/release/flow-agent"
          : "agent/target/debug/flow-agent",
        [],
        {
          cwd,
          stdio: "inherit",
          env: {
            PATH: path.join(cwd, "bin") + path.delimiter + process.env.PATH,
            STATE: path.resolve(dir),
            MQTT_TLS_PORT: "48728",
            EDITOR_TLS_PORT: "49728",
            MQTT_HOST: "127.0.0.1",
            MQTT_CA: folder + "/ca.pem",
            DEVICE_CERT: folder + "/device.pem",
            DEVICE_KEY: folder + "/device.key",
            DEVICE_TOKEN_FILE: folder + "/device.token",
            RED_PORT: "41828",
          },
        },
      );
    } else id = (await api("register", { ...device, port: 41828 })).id;
    const until = async (predicate) => {
      let d;
      for (let i = 0; i < 130; i++) {
        [d] = await api("devices");
        if (predicate(d)) return d;
        if (d.failure && !d.runtimeChange) throw Error(d.failure);
        await wait(500);
      }
      throw Error(
        JSON.stringify([
          d.status,
          d.applied,
          d.generation,
          d.redVersion,
          d.runtimeChange,
          d.failure,
          d.logs?.slice(-4),
        ]),
      );
    };
    const ready = (d) =>
      d.online &&
      d.status === "실행 중" &&
      d.applied === d.generation &&
      d.redVersion;
    if (remote) {
      const pending = await until((x) => x.online && x.pendingApproval);
      await api("approve-device", { id, expected: pending.generation });
    }
    let d = await until(ready);
    console.log("initial", d.redVersion, d.releaseCapable);
    assert.equal(d.redVersion, "4.1.20");
    let failures = 0;
    const health = http.createServer((req, res) => {
      if (failures > 0) {
        failures--;
        res.statusCode = 503;
      }
      res.end("ready");
    });
    health.listen(0, "127.0.0.1");
    await once(health, "listening");
    t.after(() => health.close());
    const flows = [
      { id: "a", type: "tab", label: "Health" },
      {
        id: "get",
        z: "a",
        x: 110,
        y: 80,
        type: "http in",
        method: "get",
        url: "/m27",
        wires: [["msg"]],
      },
      {
        id: "msg",
        z: "a",
        x: 320,
        y: 80,
        type: "http request",
        method: "GET",
        ret: "txt",
        url: "http://127.0.0.1:" + health.address().port + "/ready",
        wires: [["out"]],
      },
      { id: "out", z: "a", x: 510, y: 80, type: "http response", wires: [] },
    ];
    await api("command", { id, action: "deploy", flows, healthPath: "/m27" });
    d = await until((x) => ready(x) && x.versions[0]?.outcome === "success");
    const probe = async () =>
      assert.equal(
        await (await fetch("http://127.0.0.1:41828/m27")).text(),
        "ready",
      );
    await probe();
    await api(
      "runtimes",
      {
        id,
        action: "switch",
        version: pack.version,
        expected: d.generation - 1,
      },
      409,
    );
    if (process.env.M27_BROWSER || process.env.M70_BROWSER) {
      browser = await chromium.launch({ channel: "chrome" });
      const p = await browser.newPage({
        viewport: { width: 1440, height: 940 },
      });
      p.setDefaultTimeout(10000);
      await p.goto(base + "#" + admin);
      if (process.env.M70_BROWSER) {
        await p.getByLabel("메뉴 및 장치 검색").waitFor();
        await p.keyboard.press("Control+k");
        await p.getByPlaceholder("메뉴, 장치, 태그 검색").fill("업데이트 센터");
        await p.keyboard.press("Enter");
        await p.locator(".up-entry input:enabled").first().check();
        await p.screenshot({
          path: "recordings/update-center.png",
          fullPage: true,
        });
        await p.getByRole("button", { name: "다크 모드" }).click();
        await p.setViewportSize({ width: 390, height: 844 });
        await p.screenshot({
          path: "recordings/update-mobile.png",
          fullPage: true,
        });
        assert.ok(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
        );
        await p.setViewportSize({ width: 1440, height: 940 });
        await p.getByRole("button", { name: "선택 업데이트 (1)" }).click();
      } else {
        await p.locator("nav").getByText("인프라 운영").click();
        await p
          .getByRole("button", { name: "Node-RED 버전", exact: true })
          .click();
        await p.getByLabel("설치할 Node-RED 버전").selectOption(pack.version);
        await p.getByRole("button", { name: "버전 전환", exact: true }).click();
      }
      await p.locator(".action-dialog [data-confirm]").click();
    } else
      await api("runtimes", {
        id,
        action: "switch",
        version: pack.version,
        expected: d.generation,
      });
    d = await until(
      (x) => !x.runtimeChange?.pending && x.runtimeChange?.to === pack.version,
    );
    console.log("switch", d.redVersion, d.runtimeChange?.outcome, d.failure);
    assert.equal(d.redVersion, "5.0.12");
    assert.equal(d.runtimeChange.outcome, "success");
    await probe();
    if (browser) {
      const p = browser.contexts()[0].pages()[0];
      if (process.env.M70_BROWSER)
        await p.locator(".up-entry .up-go").nth(1).click();
      await p.getByRole("button", { name: "이전 버전으로 롤백" }).waitFor();
      if (!process.env.M70_BROWSER)
        await p.screenshot({ path: "recordings/m27.png" });
      await p.getByRole("button", { name: "이전 버전으로 롤백" }).click();
      await p.locator(".action-dialog [data-confirm]").click();
    } else
      await api("runtimes", { id, action: "rollback", expected: d.generation });
    d = await until((x) => x.runtimeHistory?.length === 2);
    console.log("rollback", d.redVersion, d.runtimeChange?.outcome, d.failure);
    assert.equal(d.redVersion, "4.1.20");
    assert.equal(d.runtimeChange.outcome, "success");
    await probe();

    failures = 3;
    await api("runtimes", {
      id,
      action: "switch",
      version: pack.version,
      expected: d.generation,
    });
    d = await until((x) => x.runtimeHistory?.length === 3);
    console.log(
      "auto recovery",
      d.redVersion,
      d.runtimeChange.outcome,
      d.failure,
    );
    assert.equal(d.runtimeChange.outcome, "retained");
    assert.match(d.failure, /HTTP 503/);
    assert.equal(d.redVersion, "4.1.20");
    await probe();
    const deviceDir = fs.readdirSync(dir).find((x) => /^[a-f0-9]{16}$/.test(x));
    assert.equal(
      fs.readdirSync(path.join(dir, deviceDir, "runtime-backups")).length,
      3,
    );
  },
);

test("M27 잘못된 버전, 위변조된 패키지와 권한 없는 변경을 거부한다", async (t) => {
  const { stage } = await import("./agent/runtime-switch.mjs");
  const { switchRuntime } = await import("./runtime-releases.mjs");
  await assert.rejects(async () => prepare("latest"), { code: 400 });
  assert.throws(() => switchRuntime({}, { role: "operator" }, {}, new Map()), {
    code: 403,
  });
  const dir = fs.mkdtempSync(".state-test-m27-corrupt-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(dir + "/inbox");
  const sha = "a".repeat(64);
  fs.writeFileSync(dir + "/inbox/" + sha + ".nrpack", "bad");
  await assert.rejects(stage(dir, sha, "5.0.12"), /SHA-256/);
  assert.equal(fs.existsSync(dir + "/runtimes/" + sha), false);
});
