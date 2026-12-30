import { testAdmin } from "./test-admin.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { connect } from "./storage.mjs";
import { hash } from "./fleet.mjs";
async function eventually(check, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await wait(300);
  }
  assert.fail(
    "시간 내 예상 상태에 도달하지 못했습니다. " +
      check.toString().slice(0, 130),
  );
}
async function stop(p, signal = "SIGTERM") {
  if (p && p.exitCode === null && p.signalCode === null) {
    p.kill(signal);
    await once(p, "exit");
  }
}
test(
  "M8 서명 검증, Rust Agent 교체, 기동 실패 복원",
  { timeout: 115000 },
  async (t) => {
    const env = {
      ...process.env,
      STATE: fs.mkdtempSync(".state-test-"),
      PORT: "43113",
    };
    let server, admin, supervisor;
    const startServer = async () => {
      server = spawn(process.execPath, ["server.mjs"], {
        env,
        stdio: ["ignore", "pipe", "inherit"],
      });
      admin = await testAdmin(server, env);
    };
    t.after(async () => {
      await stop(supervisor);
      await stop(server);
      const sql = await connect();
      await sql.query(
        "DROP SCHEMA IF EXISTS flow_" +
          hash(path.resolve(env.STATE)).slice(0, 20) +
          " CASCADE",
      );
      await sql.end();
      fs.rmSync(env.STATE, { recursive: true, force: true });
    });
    await startServer();
    const call = async (route, data = {}, code = 200) => {
      const r = await fetch("http://127.0.0.1:43113/" + route, {
        method: "POST",
        headers: { authorization: "Bearer " + admin },
        body: JSON.stringify(data),
      });
      assert.equal(r.status, code, await r.clone().text());
      return r.json();
    };
    const root = path.resolve(env.STATE);
    const { id, secret } = await call("register", { name: "Managed edge" });
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const pem = privateKey.export({ type: "pkcs8", format: "pem" });
    fs.writeFileSync(
      root + "/trust.pem",
      publicKey.export({ type: "spki", format: "pem" }),
    );
    const releases = root + "/releases";
    const publishVersion = (binary, v) => publish(binary, v, releases, pem);
    const run = () =>
      spawn("agent/target/debug/flow-agent", ["--supervise"], {
        env: {
          ...env,
          RED_PORT: "41898",
          DEVICE_TOKEN: secret,
          AGENT_BINARY: "agent/target/debug/flow-agent",
          UPDATE_SOURCE: releases,
          UPDATE_PUBLIC_KEY: root + "/trust.pem",
          UPDATE_HOME: root + "/updates",
        },
        stdio: ["ignore", "ignore", "inherit"],
      });
    const read = async () => (await call("devices"))[0];
    const job = async (version, code = 200) =>
      call(
        "agent-update",
        { id, version, expected: (await read()).generation },
        code,
      );
    const outcome = async (result) =>
      eventually(async () => (await read()).upgrade?.result === result, 45000);
    fs.cpSync("agent/src", root + "/src", { recursive: true });
    for (const f of ["Cargo.lock", "Cargo.toml"])
      fs.writeFileSync(
        root + "/" + f,
        fs
          .readFileSync("agent/" + f, "utf8")
          .replace('name = "flow-agent"\nversion = "0.23.0"', 'name = "flow-agent"\nversion = "0.23.1"'),
      );
    execFileSync(
      "cargo",
      [
        "build",
        "--offline",
        "--locked",
        "--quiet",
        "--manifest-path",
        root + "/Cargo.toml",
      ],
      { timeout: 70000 },
    );
    const next = root + "/target/debug/flow-agent";
    publishVersion(next, "0.23.1");
    const releaseDir =
      releases + "/" + process.platform + "-" + process.arch + "/0.23.1";
    const signature = fs.readFileSync(releaseDir + "/release.json");
    const envelope = JSON.parse(signature);
    fs.writeFileSync(
      releaseDir + "/release.json",
      JSON.stringify({ ...envelope, signature: "bad" }),
    );
    supervisor = run();
    await eventually(async () => {
      const d = await read();
      return d.managedUpdates && d.status === "실행 중";
    });
    await job("0.23.0", 400);
    await job("0.23.1");
    await outcome("rejected");
    assert.equal((await read()).agent, "0.23.0");
    fs.writeFileSync(releaseDir + "/release.json", signature);
    const ops = (action, params, code) =>
      call("operations", { team: "기본 팀", action, ...params }, code);
    const publicText = fs.readFileSync(root + "/trust.pem", "utf8");
    await ops(
      "release",
      { envelope: { ...envelope, signature: "bad" }, publicKey: publicText },
      400,
    );
    const release = await ops("release", { envelope, publicKey: publicText });
    const schedule = {
      ...release,
      app: "기본 앱",
      group: "개발",
      start: Date.now() + 1800,
      batch: 2,
      duration: 10,
      interval: 0,
      ids: [id],
    };
    await ops("campaign", schedule, 400);
    await ops("approve", release);
    const campaign = await ops("campaign", schedule);
    await ops("pause", campaign);
    await wait(2200);
    assert.equal((await read()).upgrade.result, "rejected");
    await ops("resume", campaign);
    await outcome("success");
    await eventually(
      async () => (await call("overview")).campaigns[0].status === "done",
    );
    assert.equal((await read()).agent, "0.23.1");
    const bad = root + "/fails-on-start";
    fs.writeFileSync(
      bad,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "flow-agent 0.23.2"; exit 0; fi\nexit 1\n',
      { mode: 0o700 },
    );
    publishVersion(bad, "0.23.2");
    await job("0.23.2");
    await outcome("rollback");
    assert.equal((await read()).agent, "0.23.1");
    await stop(supervisor);
    await stop(server);
    await startServer();
    assert.equal((await call("overview")).campaigns[0].status, "done");
    supervisor = run();
    await eventually(async () => {
      const d = await read();
      return (
        d.online &&
        d.status === "실행 중" &&
        d.agent === "0.23.1" &&
        d.upgrade.result === "rollback"
      );
    });
  },
);
import { generateKeyPairSync } from "node:crypto";
import { publish } from "./agent/release.mjs";

import { operation, advance } from "./operations.mjs";
test("캠페인 유지보수 시간, 1대 선행 적용, 장애시 중단과 재개", async () => {
  const now = Date.now(),
    team = "A",
    admin = { role: "admin", name: "Admin" };
  const devices = Array.from({ length: 4 }, (_, n) => ({
    id: "D" + n,
    name: "D" + n,
    team,
    app: "a",
    group: "g",
    running: true,
    generation: 1,
  }));
  const reports = new Map(
    devices.map((d) => [
      d.id,
      {
        agent: "0.7.0",
        managedUpdates: true,
        targetPlatform: "linux",
        targetArch: "arm64",
        seen: now,
        status: "실행 중",
        applied: 1,
      },
    ]),
  );
  const db = {
    devices,
    teams: [team],
    catalog: [
      {
        kind: "release",
        team,
        version: "0.23.0",
        id: "v",
        approved: true,
        expires: now + 3 * 86400000,
        platform: "linux",
        arch: "arm64",
      },
    ],
    campaigns: [],
    audit: [],
  };
  const body = {
    team,
    action: "campaign",
    app: "a",
    group: "g",
    id: "v",
    ids: devices.map((d) => d.id),
    duration: 1,
    interval: 0,
    batch: 2,
    start: now + 1000,
  };
  await assert.rejects(operation(db, { role: "operator" }, body, reports), {
    code: 403,
  });
  const job = await operation(db, admin, body, reports);
  const c = db.campaigns[0];
  assert.equal(advance(db, reports, now), false);
  assert.equal(advance(db, reports, now + 65000), false);
  const start = now + 86401000;
  for (const r of reports.values()) r.seen = start;
  advance(db, reports, start);
  assert.equal(devices.filter((d) => d.upgrade).length, 1);
  devices[0].upgrade.result = "rollback";
  advance(db, reports, start);
  assert.equal(c.status, "blocked");
  await operation(db, admin, { team, action: "resume", ...job }, reports);
  advance(db, reports, start);
  assert.equal(devices.filter((d) => d.upgrade).length, 1);
  devices[0].upgrade.result = "success";
  reports.get("D0").agent = "0.23.0";
  advance(db, reports, start);
  assert.equal(devices.filter((d) => d.upgrade).length, 3);
  db.catalog[0].revoked = now;
  advance(db, reports, start);
  assert.equal(c.status, "blocked");
  assert.equal(devices[3].upgrade, undefined);
});
