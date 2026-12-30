import { initializePKI } from "./identity.mjs";
import { setup } from "./agent/installer/setup.mjs";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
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

import { chromium } from "playwright-core";
test("M43 ZIP 분할 재개 및 M44 현장 진단", { timeout: 300000 }, async (t) => {
  const dir = fs.mkdtempSync(".state-test-sw-");
  const env = { ...process.env, STATE: dir, PORT: "43748" };
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" });
  env.FLOW_SOFTWARE_PUBLIC_KEY = dir + "/public";
  fs.writeFileSync(dir + "/public", pem);
  fs.writeFileSync(
    dir + "/private",
    privateKey.export({ type: "pkcs8", format: "pem" }),
    { mode: 0o600 },
  );
  fs.writeFileSync(
    dir + "/demo.c",
    '#include <stdio.h>\n#include <stdlib.h>\n#include <unistd.h>\nint main(){if(!fopen("resource","r"))return 1;printf("started %s\\n",getenv("APP_LABEL"));fflush(stdout);sleep(180);}',
  );
  execFileSync("cc", ["demo.c", "-o", "demo"], { cwd: dir });
  fs.writeFileSync(dir + "/resource", Buffer.alloc(9 * 1048576));
  execFileSync("zip", ["bundle.zip", "demo", "resource"], { cwd: dir });
  const approval = execFileSync(
    process.execPath,
    [
      "sign-release.mjs",
      "demo",
      "1.0.0",
      process.platform,
      process.arch,
      "host",
      dir + "/bundle.zip",
      "demo",
      dir + "/out",
    ],
    { env: { ...env, SIGNING_KEY_FILE: dir + "/private" } },
  )
    .toString()
    .trim();
  const bundle = JSON.parse(fs.readFileSync(dir + "/out.json"));
  fs.writeFileSync(
    dir + "/policy",
    JSON.stringify({
      publicKey: pem,
      downloadKiBps: 1024,
      apps: {
        demo: {
          runtime: "host",
          offlineStart: true,
          approvals: [approval],
          environment: { APP_LABEL: "testsecret" },
        },
      },
    }),
  );
  {
    initializePKI(dir + "/pki", "127.0.0.1");
    Object.assign(env, {
      FLOW_PKI_DIR: dir + "/pki",
      MQTT_BIND: "127.0.0.1",
      MQTT_TLS_PORT: "48748",
      EDITOR_TLS_PORT: "49748",
    });
  }
  const base = "http://127.0.0.1:43748/";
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
  let admin = await testAdmin(server, env);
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
    name: "Edge 01",
    app: "실습",
    group: "테스트",
  };
  let id;
  {
    const invite = await api("provision", { ...device, action: "invite" });
    fs.copyFileSync(dir + "/pki/ca.pem", dir + "/ca.pem");
    id = (await setup(dir, "127.0.0.1", invite.code, 49748)).id;
    const folder = path.resolve(dir, "config");
    const cwd = process.env.SOFTWARE_AGENT_PAYLOAD || process.cwd();
    agent = spawn(
      process.env.SOFTWARE_AGENT_PAYLOAD
        ? "agent/target/release/flow-agent"
        : "agent/target/debug/flow-agent",
      [],
      {
        cwd,
        stdio: "inherit",
        env: {
          PATH: path.join(cwd, "bin") + path.delimiter + process.env.PATH,
          STATE: path.resolve(dir),
          HOME: process.env.HOME,
          FLOW_LOCAL_PORT: "34841",
          FLOW_APP_POLICY: path.resolve(dir, "policy"),
          MQTT_TLS_PORT: "48748",
          EDITOR_TLS_PORT: "49748",
          MQTT_HOST: "127.0.0.1",
          MQTT_CA: folder + "/ca.pem",
          DEVICE_CERT: folder + "/device.pem",
          DEVICE_KEY: folder + "/device.key",
          DEVICE_TOKEN_FILE: folder + "/device.token",
          RED_PORT: "41848",
        },
      },
    );
  }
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
  {
    const pending = await until((x) => x.online && x.pendingApproval);
    await api("approve-device", { id, expected: pending.generation });
  }
  const owner = { name: "승인자", login: "owner", password: randomUUID() };
  await api("accounts", { action: "setup", ...owner });
  const approver = (await api("login", owner)).secret;
  const uploader = admin;
  const sw = (action, fields = {}, code) =>
    api("software", { action, team: device.team, ...fields }, code);
  async function poll(fn) {
    let x;
    for (let i = 0; i < 65; i++) {
      x = await sw("list");
      if (fn(x)) return x;
      await wait(1000);
    }
    throw Error(JSON.stringify([x.plans, x.agents]));
  }
  await poll((x) => x.agents[0]?.v2);
  await sw("part", { bundle, index: 0, data: "eA==" }, 409);
  const bytes = fs.readFileSync(dir + "/out.flowbin");
  await sw("part", {
    bundle,
    index: 0,
    data: bytes.subarray(0, 4194304).toString("base64"),
  });
  assert.deepEqual((await sw("resume", { bundle })).missing, [1, 2]);
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.on("pageerror", (e) => console.error(e.message));
  await page.goto(base + "#" + admin);
  await page
    .getByRole("button", { name: "소프트웨어", exact: true })
    .click({ timeout: 10000 });

  await page.getByLabel("서명된 패키지").setInputFiles(dir + "/out.json");
  await page.getByLabel("분할 전송 파일").setInputFiles(dir + "/out.flowbin");
  await page.getByRole("button", { name: "패키지 등록" }).click();
  const pkg = (await poll((x) => x.packages.length)).packages[0];
  assert.equal(pkg.approval, approval);
  await sw("approve", { id: pkg.id }, 403);
  admin = approver;
  await sw("approve", { id: pkg.id });
  await sw("deploy", { id: pkg.id, device: id });
  const transferring = await poll(
    (x) => x.agents[0].metrics[0]?.transfer?.total,
  );
  const { id: pid, revision } = transferring.plans[0];
  await sw("pause-transfer", { id: pid, revision });
  await wait(2500);
  assert.equal((await sw("list")).plans[0].paused, true);
  await sw("resume-transfer", { id: pid, revision });
  const initial = await poll((x) => x.plans[0]?.status === "running");
  assert.ok(initial.agents[0].metrics[0].memory);
  assert.match(initial.agents[0].metrics[0].logs, /started/);
  assert.doesNotMatch(initial.agents[0].metrics[0].logs, /testsecret/);
  const local = "http://127.0.0.1:34841";
  await page.goto(local);
  await page.getByText("● 관리 서버 연결됨").waitFor();
  await page.getByText("demo 1.0.0", { exact: true }).waitFor();
  const diag = await (await fetch(local + "/diagnostics.json")).json();
  assert.ok(diag.certificate);
  assert.ok(diag.samples.length > 1);
  assert.equal(diag.probes.length, 2);
  assert.ok(diag.runtimeLog.length);
  assert.ok(
    diag.appEvents.some((a) => a.name === "demo" && a.status === "running"),
  );
  await page.locator("#pause").click();
  await page.getByText("갱신 재개").click();
  await page.getByLabel("로그 수준").selectOption("warn");
  await page.getByLabel("로그 수준").selectOption("");
  await page.locator("#theme").click();
  if (!(await page.locator("body.dark").count()))
    await page.locator("#theme").click();
  await page.screenshot({ path: "recordings/agent-dark.png", fullPage: true });
  await page.locator("#theme").click();
  assert.doesNotMatch(JSON.stringify(diag), /token|private|testsecret/i);
  assert.equal(diag.apps[0].status, "running");
  assert.ok(!(await fetch(local + "/status", { method: "POST" })).ok);
  assert.ok(
    !(
      await fetch(local + "/status", {
        headers: { Origin: "https://example.com" },
      })
    ).ok,
  );
  fs.mkdirSync("recordings", { recursive: true });
  await page.screenshot({ path: "recordings/agent-local.png", fullPage: true });
  const plan = { id: initial.plans[0].id };
  await sw("stop", plan);
  await poll((x) => x.plans[0]?.status === "stopped");
  await sw("start", plan);
  await poll((x) => x.plans[0]?.status === "running");
  await sw("remove", plan);
  await poll((x) => !x.plans.length);
});
