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
test("Software mTLS 배포 및 복구", { timeout: 300000 }, async (t) => {
  const dir = fs.mkdtempSync(".state-test-sw-");
  const env = { ...process.env, STATE: dir, PORT: "43728" };
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" });
  env.FLOW_SOFTWARE_PUBLIC_KEY = dir + "/public";
  fs.writeFileSync(dir + "/public", pem);
  fs.writeFileSync(
    dir + "/private",
    privateKey.export({ type: "pkcs8", format: "pem" }),
    { mode: 0o600 },
  );
  const image = execFileSync(
    "docker",
    ["image", "inspect", "--format", "{{.Id}}", "node:24-bookworm-slim"],
    { encoding: "utf8" },
  ).trim();
  fs.writeFileSync(
    dir + "/policy",
    JSON.stringify({
      publicKey: pem,
      apps: { demo: { runtime: "node", image } },
    }),
  );
  {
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
    id = (await setup(dir, "127.0.0.1", invite.code, 49728)).id;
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
          FLOW_APP_POLICY: path.resolve(dir, "policy"),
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
  async function upload(version, source) {
    admin = uploader;
    fs.writeFileSync(dir + "/sample", source);
    const bundle = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "sign-software.mjs",
          "demo",
          version,
          process.arch,
          "node",
          dir + "/sample",
        ],
        { env: { ...env, SIGNING_KEY_FILE: dir + "/private" } },
      ),
    );
    await sw("upload", { bundle: { ...bundle, data: "eA==" } }, 409);
    const pkg = await sw("upload", { bundle });
    await sw("approve", pkg, 403);
    admin = approver;
    await sw("approve", pkg);
    return pkg;
  }
  async function poll(fn) {
    let x;
    for (let i = 0; i < 65; i++) {
      x = await sw("list");
      if (fn(x)) return x;
      await wait(1000);
    }
    throw Error(JSON.stringify([x.plans, x.agents]));
  }
  const v1 = await upload(
    "1.0.0",
    'console.log("hello-one");setInterval(()=>{},1000)',
  );
  await poll((x) => x.agents[0]?.arch);
  await sw("deploy", { ...v1, group: device.group });
  const running = (str) =>
    poll(
      (x) =>
        x.plans[0]?.status === "running" &&
        x.agents[0].metrics[0]?.logs.includes(str),
    );
  const initial = await running("hello-one");
  const appLogs = await api("logs", { id, source: "software", q: "hello-one" });
  assert.equal(appLogs.rows.length, 1);
  assert.equal(appLogs.rows[0].source, "app:demo");
  const plan = { id: initial.plans[0].id };
  console.log("started", initial.agents[0].metrics[0]);
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.on("pageerror", (e) => console.error(e.message));
  await page.goto(base + "#" + admin);
  await page
    .getByRole("button", { name: "소프트웨어", exact: true })
    .click({ timeout: 10000 });
  await page.getByText("최근 로그", { exact: true }).click({ timeout: 10000 });
  await page
    .getByText("hello-one", { exact: false })
    .first()
    .waitFor({ timeout: 5000 });
  await page.screenshot({
    path: process.env.SOFTWARE_SCREENSHOT || dir + "/software.png",
    fullPage: true,
  });
  await browser.close();
  browser = null;
  const v2 = await upload(
    "2.0.0",
    'console.log("hello-two");setInterval(()=>{},1000)',
  );
  await sw("deploy", { ...v2, device: id });
  await running("hello-two");
  await sw("rollback", plan);
  await running("hello-one");
  await sw("stop", plan);
  await poll((x) => x.plans[0]?.status === "stopped");
  await sw("start", plan);
  await running("hello-one");
  await sw("restart", plan);
  await running("hello-one");
  const broken = await upload("3.0.0", "process.exit(1)");
  await sw("deploy", { ...broken, device: id });
  await poll((x) => x.plans[0]?.status === "failed");
  const key = fs.readFileSync(dir + "/config/device.token", "utf8").trim();
  const containers = () =>
    execFileSync(
      "docker",
      [
        "ps",
        "--filter",
        "label=flow.owner=" + hash(key).slice(0, 24),
        "--format",
        "{{.ID}}",
      ],
      { encoding: "utf8" },
    ).trim();
  assert.match(
    execFileSync("docker", ["logs", containers()], { encoding: "utf8" }),
    /hello-one/,
  );
  await sw("remove", plan);
  await poll((x) => !x.plans.length);
  assert.equal(containers(), "");
});
