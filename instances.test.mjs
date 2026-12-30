import { test } from "node:test";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import { testAdmin } from "./test-admin.mjs";
import { hash } from "./fleet.mjs";
import { connect } from "./storage.mjs";
import { tlsFixture } from "./tls-fixture.mjs";
import { chromium } from "playwright-core";

test(
  "M48 다중 인스턴스 보호, 플로우 복제·이전·복원",
  { timeout: 95000 },
  async (t) => {
    const root = fs.mkdtempSync(".state-test-instances-"),
      live = path.resolve(root, "existing");
    const env = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      STATE: root,
      PORT: "43719",
      ...tlsFixture(root),
      MQTT_TLS_PORT: "47719",
      EDITOR_TLS_PORT: "48719",
    };
    if (process.env.DATABASE_URL) env.DATABASE_URL = process.env.DATABASE_URL;
    const base = "http://127.0.0.1:" + env.PORT + "/",
      team = "기본 팀",
      exe = "agent/target/debug/flow-agent";
    const home = path.resolve("agent/runtime/node_modules/node-red");
    const version = JSON.parse(fs.readFileSync(home + "/package.json")).version;
    assert.equal(version, "4.1.20");
    const start = () =>
      spawn(process.execPath, ["server.mjs"], {
        env,
        stdio: ["ignore", "pipe", "inherit"],
      });
    let server = start(),
      agent,
      existing,
      browser;
    async function stop(p) {
      if (p?.exitCode === null && !p.signalCode) {
        p.kill();
        await once(p, "exit");
      }
    }
    t.after(async () => {
      await browser?.close();
      await stop(agent);
      await stop(existing);
      await stop(server);
      const sql = await connect();
      await sql.query(
        "DROP SCHEMA IF EXISTS flow_" +
          hash(path.resolve(root)).slice(0, 20) +
          " CASCADE",
      );
      await sql.end();
      fs.rmSync(root, { recursive: true, force: true });
    });
    const admin = await testAdmin(server, env);
    async function post(route, body = {}, code = 200, key = admin) {
      const res = await fetch(base + route, {
        method: "POST",
        headers: { authorization: "Bearer " + key },
        body: JSON.stringify(body),
      });
      const value = await res.json();
      assert.equal(res.status, code, route + " " + (value.error || ""));
      return value;
    }
    const hosts = (action, body = {}, code = 200, key) =>
      post("hosts", { team, action, ...body }, code, key);
    const list = async () => (await hosts("list")).hosts;
    const until = async (fn) => {
      for (let i = 0; i < 100; i++) {
        if (await fn()) return;
        await wait(250);
      }
      assert.fail(fn.toString());
    };
    const probe = async (port) => {
      try {
        return await (
          await fetch("http://127.0.0.1:" + port + "/test", {
            signal: AbortSignal.timeout(1000),
          })
        ).text();
      } catch {
        return "";
      }
    };
    const flows = (label) => [
      { type: "tab", id: "tab", label },
      {
        type: "http in",
        method: "get",
        url: "/test",
        id: "a",
        z: "tab",
        wires: [["b"]],
      },
      {
        type: "function",
        func: "msg.payload=" + JSON.stringify(label) + ";return msg",
        id: "b",
        z: "tab",
        wires: [["c"]],
      },
      { type: "http response", id: "c", z: "tab", wires: [] },
    ];
    fs.mkdirSync(live);
    fs.writeFileSync(live + "/flows.json", JSON.stringify(flows("existing")));
    fs.writeFileSync(
      live + "/settings.cjs",
      'module.exports={uiHost:"127.0.0.1",httpAdminRoot:false,flowFile:"flows.json"}',
    );
    existing = spawn(
      process.execPath,
      [
        home + "/red.js",
        "--settings",
        live + "/settings.cjs",
        "--userDir",
        live,
        "--port",
        "41850",
      ],
      { stdio: "ignore" },
    );
    await until(async () => (await probe(41850)) === "existing");
    const before = fs.readFileSync(live + "/flows.json");
    const discovered = JSON.parse(execFileSync(exe, ["--discover"], { env }));
    assert.ok(
      discovered.installations.some(
        (x) => x.home === home && x.version === version,
      ),
    );
    assert.ok(discovered.processes.some((x) => x.pid === existing.pid));
    t.diagnostic(JSON.stringify(discovered.processes));
    const viewer = (
      await post("invite", { team, name: "guest", role: "viewer" })
    ).secret;
    await hosts("list", {}, 403, viewer);
    const input = {
      name: "조립 1호기",
      instances: [
        { name: "기존 라인", port: 41850, mode: "monitor" },
        { name: "라인 A", port: 41851, mode: "managed" },
        { name: "라인 B", port: 41852, mode: "managed" },
      ],
    };
    await hosts(
      "create",
      { ...input, instances: [input.instances[1], input.instances[1]] },
      400,
    );
    assert.equal((await post("devices")).length, 0);
    const { manifest, id } = await hosts("create", input);
    const [m, a, b] = manifest.instances;
    await hosts("remove", { id }, 409);
    await post("command", { id: m.id, action: "stop" }, 404);
    await post("queue", { team, id: m.id, action: "list" }, 404);
    assert.equal((await post("devices")).length, 2);
    const file = root + "/instances.json";
    m.runtimeHome = home;
    fs.writeFileSync(file, JSON.stringify(manifest), { mode: 0o600 });
    const bad = root + "/invalid.json";
    fs.writeFileSync(bad, JSON.stringify({ ...manifest, instances: [a, a] }));
    assert.throws(
      () =>
        execFileSync(exe, ["--instances", bad], {
          env,
          stdio: "pipe",
          timeout: 2000,
        }),
      /중복/,
    );
    fs.writeFileSync(
      bad,
      JSON.stringify({ ...manifest, instances: [{ ...a, port: m.port }] }),
    );
    assert.throws(
      () =>
        execFileSync(exe, ["--instances", bad], {
          env,
          stdio: "pipe",
          timeout: 2000,
        }),
      /사용 중/,
    );
    const startAgent = () =>
      spawn(exe, ["--instances", file], { env, stdio: "inherit" });
    agent = startAgent();
    await until(async () => (await list())[0].instances.every((x) => x.online));
    assert.equal((await list())[0].instances[0].status, "TCP 응답");
    assert.equal((await list())[0].instances[0].redVersion, version);
    for (const entry of manifest.instances)
      assert.ok(!JSON.stringify(await list()).includes(entry.token));
    await Promise.all(
      [a, b].map((x) =>
        post("command", { action: "deploy", id: x.id, flows: flows(x.name) }),
      ),
    );
    await until(
      async () =>
        (await probe(a.port)) === a.name && (await probe(b.port)) === b.name,
    );
    const get = async (id) => (await post("devices")).find((d) => d.id === id);
    await until(
      async () =>
        (await get(a.id)).versions[0].outcome === "success" &&
        (await get(b.id)).versions[0].outcome === "success",
    );
    const expected = {
      [a.id]: (await get(a.id)).generation,
      [b.id]: (await get(b.id)).generation,
    };
    const copy = {
      id: a.id,
      action: "deploy",
      cloneFrom: b.id,
      version: 1,
      expected,
    };
    await post("command", copy, 403, viewer);
    await post("command", copy);
    await post("command", copy, 409);
    await until(
      async () =>
        (await get(a.id)).versions[1].outcome === "success" &&
        (await probe(a.port)) === b.name,
    );
    const target = await get(a.id);
    assert.equal(target.versions[1].clone.before, 1);
    await post("command", {
      id: b.id,
      action: "stop",
      cutoverTo: a.id,
      expected: { ...expected, [a.id]: target.generation },
    });
    await until(async () => (await get(b.id)).status === "중지됨");
    assert.equal(await probe(a.port), b.name);
    await post("restore", {
      id: a.id,
      version: 1,
      expected: target.generation,
    });
    await post("command", { id: b.id, action: "start" });
    await until(
      async () =>
        (await probe(a.port)) === a.name && (await probe(b.port)) === b.name,
    );
    const pid = agent.pid;
    await post("command", { id: a.id, action: "stop" });
    await until(async () => (await list())[0].instances[1].status === "중지됨");
    assert.equal(await probe(a.port), "");
    assert.equal(await probe(b.port), b.name);
    assert.equal(agent.pid, pid);
    await stop(server);
    server = start();
    assert.equal(await testAdmin(server, env), admin);
    await until(async () => (await list())[0].instances.every((x) => x.online));
    if (process.env.CAPTURE) {
      browser = await chromium.launch({ channel: "chrome" });
      const page = await browser.newPage({
        viewport: { width: 1440, height: 960 },
      });
      page.setDefaultTimeout(8000);
      await page.goto(base + "#" + admin);
      await page.locator("nav").getByText("인프라 운영").click();
      await page.getByRole("button", { name: "호스트 및 인스턴스" }).click();
      await page.getByText("기존 라인", { exact: true }).waitFor();
      await page.locator(".transfer-review summary").first().click();
      await page.getByLabel("원본 인스턴스").selectOption(b.id);
      await page.getByLabel("비교 대상").selectOption(a.id);
      await page.getByText("복제 배포", { exact: true }).waitFor();
      await page.screenshot({
        path: "recordings/flow-transfer.png",
        fullPage: true,
      });
      await page
        .getByRole("button", { name: "복제 배포", exact: true })
        .click();
      await page.locator("[data-confirm]").click();
      await until(async () => (await probe(a.port)) === b.name);
      const cutover = page.getByRole("button", {
        name: "이전 완료 · 원본 중지",
      });
      await cutover.click({ timeout: 15000 });
      await page.locator("[data-confirm]").click();
      await until(async () => (await get(b.id)).status === "중지됨");
      assert.equal(await probe(a.port), b.name);
      await page.getByRole("button", { name: /복제 전 v3 복원/ }).click();
      await page.locator("[data-confirm]").click();
      await until(async () => (await probe(a.port)) === a.name);
      await page.locator(".transfer-review summary").first().click();
      await page.locator(".host-create summary").click();
      await page.getByLabel("탐색 결과 파일").setInputFiles({
        name: "discovery.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify({ processes: [{ port: m.port }] })),
      });
      await page.locator("[data-confirm]").click();
      await page.getByPlaceholder("예: 조립 1호기").fill("검증용 관찰 호스트");
      await page
        .getByRole("button", { name: "호스트 등록", exact: true })
        .click();
      await page.locator("[data-confirm]").click();
      const downloading = page.waitForEvent("download");
      await page.getByText("instances.json 저장").click();
      const file = await downloading;
      const data = JSON.parse(fs.readFileSync(await file.path()));
      assert.equal(data.instances[0].mode, "monitor");
      assert.equal(data.instances[0].port, m.port);
      await hosts("remove", { id: data.host });
      await page.setViewportSize({ width: 390, height: 860 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    }
    await stop(agent);
    assert.equal(existing.exitCode, null);
    assert.equal(await probe(m.port), "existing");
    assert.deepEqual(fs.readFileSync(live + "/flows.json"), before);
  },
);
