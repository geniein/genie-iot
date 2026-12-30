import { startBroker } from "../mqtt.mjs";
import { hash, token } from "../fleet.mjs";
import { tlsFixture } from "../tls-fixture.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import fs from "node:fs";
import assert from "node:assert/strict";
const dir = fs.mkdtempSync(".state-test-m16-"),
  secret = token();
const samples = [];
let close, agent;
try {
  const cert = { ...tlsFixture(dir), MQTT_TLS_PORT: "47618" };
  Object.assign(process.env, cert);
  close = await startBroker(
    { byKey: new Map([[hash(secret), { id: "probe" }]]) },
    44618,
    (_, report) => {
      samples.push({
        time: performance.now(),
        bytes: Buffer.byteLength(JSON.stringify(report)),
        generation: report.generation,
      });
      return {
        generation: 1,
        version: 0,
        running: false,
        env: {},
        restartLimit: 3,
        profile: "",
      };
    },
  );
  agent = spawn("agent/target/debug/flow-agent", [], {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      STATE: dir,
      DEVICE_TOKEN: secret,
      PORT: "43618",
      RED_PORT: "41618",
      ...cert,
    },
    stdio: "inherit",
  });
  for (let i = 0; i < 200 && samples.length < 8; i++) await wait(100);
  assert.ok(samples.length >= 8);
  const steady = samples.slice(1);
  assert.ok(steady.every((s) => s.generation === 1));
  const interval = (steady.at(-1).time - steady[0].time) / (steady.length - 1);
  const bytes = steady.reduce((n, s) => n + s.bytes, 0) / steady.length;
  console.log(
    JSON.stringify({
      steadySamples: steady.length,
      intervalMs: Math.round(interval),
      reportBytes: Math.round(bytes),
    }),
  );
} finally {
  if (agent && agent.exitCode === null) {
    agent.kill();
    await once(agent, "exit", { signal: AbortSignal.timeout(5000) }).catch(() =>
      agent.kill("SIGKILL"),
    );
  }
  close?.();
  fs.rmSync(dir, { recursive: true, force: true });
}
