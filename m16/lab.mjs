import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
const mode = process.argv[2];
const ctx = "colima-m16";
const env = { ...process.env };
for (const k of [
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "COMPOSE_FILE",
  "COMPOSE_PROFILES",
])
  delete env[k];
const exec = (cmd, args, show = false) =>
  execFileSync(cmd, args, {
    env,
    stdio: show ? "inherit" : "pipe",
    encoding: "utf8",
  })?.trim();
if (mode === "up")
  exec(
    "colima",
    [
      "start",
      "m16",
      "--cpu",
      "6",
      "--memory",
      "12",
      "--disk",
      "60",
      "--activate=false",
    ],
    true,
  );
assert.equal(
  exec("docker", [
    "context",
    "inspect",
    ctx,
    "--format",
    "{{.Endpoints.docker.Host}}",
  ]),
  "unix://" + os.homedir() + "/.colima/m16/docker.sock",
);
const docker = (...args) => exec("docker", ["--context", ctx, ...args]);
const compose = (...args) => [
  "--context",
  ctx,
  "compose",
  "-f",
  "m16/compose.yaml",
  "-p",
  "flow-m16",
  ...args,
];
const file = ".m16/credentials.json";
if (mode === "up") {
  fs.mkdirSync(".m16/metrics", { recursive: true });
  if (!fs.existsSync(file))
    fs.writeFileSync(
      file,
      JSON.stringify({
        LAB_PASSWORD: randomBytes(24).toString("hex"),
        DASH_PASSWORD: randomBytes(20).toString("hex"),
      }),
      { flag: "wx", mode: 0o600 },
    );
}
Object.assign(env, JSON.parse(fs.readFileSync(file)));
async function check() {
  const services = docker(
    ...compose("ps", "--services", "--status", "running"),
  ).split("\n");
  for (const s of ["db", "exporter", "prometheus", "grafana"])
    assert.ok(services.includes(s), s + " unavailable");
  assert.equal(docker(...compose("port", "db", "5432")), "127.0.0.1:56416");
  assert.equal(
    docker(...compose("port", "grafana", "3000")),
    "127.0.0.1:13016",
  );
  assert.equal(
    docker(...compose("port", "prometheus", "9090")),
    "127.0.0.1:19016",
  );
  for (let i = 0; i < 30; i++) {
    try {
      const auth =
        "Basic " + Buffer.from("admin:" + env.DASH_PASSWORD).toString("base64");
      const dash = await fetch(
        "http://127.0.0.1:13016/api/dashboards/uid/flow-m16",
        { headers: { authorization: auth } },
      );
      const up = await fetch(
        "http://127.0.0.1:19016/api/v1/query?query=up%7Bjob%3D%22m16%22%7D",
      );
      if (dash.ok && (await up.json()).data.result[0]?.value[1] === "1") return;
    } catch {}
    await wait(1000);
  }
  throw Error("Monitoring unavailable");
}
if (mode === "down") {
  assert.ok(
    !fs.existsSync(".m16/lock") && !fs.existsSync(".m16/soak.lock"),
    "Active lab",
  );
  exec("docker", compose("down"), true);
} else {
  if (mode === "up") exec("docker", compose("up", "-d", "--wait"), true);
  await check();
  console.log("M16 monitoring ready • http://127.0.0.1:13016");
  if (mode === "capture")
    await (await import("./dashboard.mjs")).capture(env.DASH_PASSWORD);
  if (mode === "sweep") {
    const max = Number(process.argv[3] || 1000);
    const stages = [100, 500, 1000, 2500, 5000, 10000];
    assert.ok(stages.includes(max));
    const { run } = await import("./simulate.mjs");
    for (const size of stages.filter((n) => n <= max)) {
      for (let i = 0; i < 3; i++) {
        await check();
        await run(env.LAB_PASSWORD, [size, 600, Math.min(1000, size), 120]);
      }
    }
  }
  if (mode === "run") {
    const { run } = await import("./simulate.mjs");
    await run(env.LAB_PASSWORD, process.argv.slice(3));
  }
}
