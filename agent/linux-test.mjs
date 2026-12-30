import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { tlsFixture } from "../tls-fixture.mjs";
const id = "fp-m3-" + randomBytes(5).toString("hex");
const server = id + "-server",
  db = id + "-db",
  device = id + "-agent",
  image = "flow-platform-agent:0.23-runtime";
const dir = fs.mkdtempSync(".state-test-");
const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 60000,
  }).trim();
const run = (...args) => docker("run", "-d", "--network", id, ...args);
const code = (name, s) =>
  docker("exec", name, "node", "--input-type=module", "-e", s);
const post = (route, data = {}) =>
  JSON.parse(
    code(
      server,
      `
import pg from "pg"
const client=new pg.Client(process.env.DATABASE_URL)
await client.connect()
const {admin}=(await client.query("select admin from flow_main.config")).rows[0]
await client.end()
const res=await fetch("http://127.0.0.1:3100/${route}",{method:"POST",headers:{Authorization:"Bearer "+admin},body:JSON.stringify(${JSON.stringify(data)})})
if(!res.ok)throw Error("HTTP "+res.status)
console.log(JSON.stringify(await res.json()))`,
    ),
  );
async function until(check, ms = 40000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (check()) return;
    } catch {}
    await wait(600);
  }
  throw Error("timeout: " + check.toString().slice(0, 100));
}
const hello = () =>
  code(
    device,
    'const r=await fetch("http://127.0.0.1:1880/check",{signal:AbortSignal.timeout(2000)});console.log(await r.text())',
  );
const state = () => post("devices")[0];
try {
  tlsFixture(dir, "DNS:control");
  docker("network", "create", "--internal", id);
  const pw = randomBytes(20).toString("hex");
  run(
    "--name",
    db,
    "--network-alias",
    "db",
    "-e",
    "POSTGRES_PASSWORD=" + pw,
    "postgres:17-alpine",
  );
  await until(() =>
    docker("exec", db, "pg_isready", "-U", "postgres").includes("accepting"),
  );
  run(
    "--name",
    server,
    "--network-alias",
    "control",
    "--entrypoint",
    "sleep",
    "-e",
    "DATABASE_URL=postgres://postgres:" + pw + "@db/postgres",
    "-e",
    "MQTT_BIND=0.0.0.0",
    "-e",
    "MQTT_CERT=/app/server.pem",
    "-e",
    "MQTT_KEY=/app/server.key",
    image,
    "infinity",
  );
  const src = dir + "/control";
  fs.mkdirSync(src);
  for (const f of [
    "schema.sql",
    "server.mjs",
    "package-admin.mjs",
    "instance-hosts.mjs",
    "command-queue.mjs",
    "editor-history.mjs",
    "lifecycle.mjs",
    "waves.mjs",
    "dispatch.mjs",
    "identity.mjs",
    "vault.mjs",
    "seal.mjs",
    "provision.mjs",
    "operations.mjs",
    "migration.mjs",
    "gateway.mjs",
    "mqtt.mjs",
    "storage.mjs",
    "auth.mjs",
    "accounts.mjs",
    "jobs.mjs",
    "telemetry.mjs",
    "monitor.mjs",
    "relations.mjs",
    "fleet.mjs",
    "rollout.mjs",
  ])
    fs.copyFileSync(f, src + "/" + f);
  for (const f of ["server.pem", "server.key"])
    fs.copyFileSync(dir + "/" + f, src + "/" + f);
  docker("cp", src + "/.", server + ":/app");
  docker(
    "exec",
    "--user",
    "root",
    server,
    "chown",
    "node:node",
    "/app/server.key",
  );
  docker(
    "exec",
    "-d",
    server,
    "sh",
    "-c",
    "unset STATE; node server.mjs >/data/server.log 2>&1",
  );
  await until(() => post("devices").length === 0, 15000);
  const registration = post("register", { name: "ARM64 edge" });
  fs.writeFileSync(dir + "/token", registration.secret, { mode: 0o600 });
  docker(
    "create",
    "--network",
    id,
    "--name",
    device,
    "--entrypoint",
    "sh",
    "-e",
    "DEVICE_TOKEN_FILE=/data/token",
    "-e",
    "MQTT_HOST=control",
    "-e",
    "MQTT_CA=/data/ca.pem",
    "-e",
    "EDITOR_TLS_PORT=9443",
    image,
    "-c",
    "while [ ! -r /data/token ]; do sleep 1; done; exec /app/flow-agent",
  );
  docker("cp", dir + "/ca.pem", device + ":/data/ca.pem");
  // Transfer the secret to a file owned by the non-root device account.
  docker("cp", dir + "/token", device + ":/data/token");
  docker("start", device);
  docker("exec", "--user", "root", device, "chown", "node:node", "/data/token");
  await wait(800);
  if (docker("inspect", "-f", "{{.State.Running}}", device) !== "true")
    throw Error("agent startup");
  await until(() => state().online);
  const flow = (label) =>
    post("command", {
      id: registration.id,
      action: "deploy",
      healthPath: "/check",
      flows: [
        { type: "tab", id: "a", label },
        {
          type: "http in",
          id: "b",
          z: "a",
          url: "/check",
          method: "get",
          wires: [["c"]],
        },
        {
          type: "change",
          id: "c",
          z: "a",
          rules: [{ t: "set", p: "payload", pt: "msg", to: label, tot: "str" }],
          wires: [["d"]],
        },
        { type: "http response", id: "d", z: "a", wires: [] },
      ],
    });
  flow("v1");
  await until(() => state().current === 1 && hello() === "v1");
  const first = state();
  console.log(first.os, first.arch, first.agent, first.transport);
  assert.equal(first.transport, "MQTT");
  post("editor", { id: registration.id, enabled: true });
  await until(() => !!post("editor-ticket", { id: registration.id }).url);
  post("editor", { id: registration.id, enabled: false });
  await until(() => {
    const d = state();
    return d.applied === d.generation && d.status === "실행 중";
  });
  docker("network", "disconnect", id, device);
  await until(() => !state().online);
  assert.equal(hello(), "v1");
  flow("v2");
  flow("v3");
  docker("restart", "-t", "10", device);
  await until(() => hello() === "v1");
  docker("network", "connect", id, device);
  await until(() => state().current === 3 && hello() === "v3", 55000);
  console.log(
    "PASS: MQTT TLS, editor WSS, network disconnect, offline restart, newest release v3",
  );
} catch (e) {
  try {
    console.error(docker("logs", "--tail", "8", device));
  } catch {}
  try {
    console.error(
      docker("exec", server, "tail", "/data/server.log").replace(
        /#\w+/g,
        "#***",
      ),
    );
  } catch {}
  console.error(e.message.replace(/postgres:\/\/[^\s]+/g, "[db]"));
  process.exitCode = 1;
} finally {
  for (const name of [device, server, db])
    try {
      docker("rm", "-fv", name);
    } catch {}
  try {
    docker("network", "rm", id);
  } catch {}
  fs.rmSync(dir, { recursive: true, force: true });
}
