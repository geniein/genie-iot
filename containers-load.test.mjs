import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";
import { testAdmin } from "./test-admin.mjs";
import { connect } from "./storage.mjs";
import { hash } from "./fleet.mjs";
const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
async function stop(p) {
  if (p?.exitCode === null) {
    p.kill();
    await once(p, "exit");
  }
}
test("M15 Docker Node-RED 동시 배포", { timeout: 170000 }, async (t) => {
  const env = {
    ...process.env,
    PORT: "43294",
    STATE: fs.mkdtempSync(".state-test-"),
  };
  let server = spawn(process.execPath, ["server.mjs"], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const volumes = new Set();
  t.after(async () => {
    await stop(server);
    await wait(900);
    const sql = await connect();
    const schema = "flow_" + hash(path.resolve(env.STATE)).slice(0, 20);
    for (const { settings } of (
      await sql.query("select settings from " + schema + ".instances")
    ).rows)
      if (settings.volumeId) volumes.add("fp-data-" + settings.volumeId);
    for (const dir of fs
      .readdirSync(env.STATE)
      .filter((x) => /^[a-f0-9]{16}$/.test(x))) {
      const name = "fp-red-" + hash(path.resolve(env.STATE, dir)).slice(0, 24);
      try {
        docker("rm", "-f", name);
      } catch {}
      volumes.add(name + "-data");
    }
    for (const v of volumes)
      try {
        docker("volume", "rm", v);
      } catch {}
    await sql.query("drop schema " + schema + " cascade");
    await sql.end();
    fs.rmSync(env.STATE, { force: true, recursive: true });
  });
  let admin = await testAdmin(server, env);
  async function call(route, data = {}, code = 200, key = admin) {
    const res = await fetch("http://127.0.0.1:" + env.PORT + "/" + route, {
      method: "POST",
      headers: { authorization: "Bearer " + key },
      body: JSON.stringify(data),
    });
    const value = await res.json();
    assert.equal(res.status, code, route + " " + (value.error || ""));
    return value;
  }
  const get = async (id) => (await call("devices")).find((d) => d.id === id);
  const until = async (id, check) => {
    let d;
    for (let i = 0; i < 100; i++) {
      d = await get(id);
      if (check(d)) return d;
      await wait(400);
    }
    assert.fail(
      [d.status, d.failure, d.generation, d.applied, d.runtimeSize].join(" "),
    );
  };
  const ready = (d) =>
    d.online &&
    d.status === "실행 중" &&
    d.generation === d.applied &&
    !d.failure;
  const start = Date.now();
  const ports = [41891, 41892, 41893];
  const ids = await Promise.all(
    ports.map(
      async (port) =>
        (
          await call("register", {
            name: "Load" + port,
            runtime: "docker",
            port,
          })
        ).id,
    ),
  );
  await Promise.all(ids.map((id) => until(id, ready)));
  const boot = Date.now();
  const flows = [
    { id: "a", type: "tab", label: "check" },
    {
      id: "b",
      z: "a",
      type: "http in",
      method: "get",
      url: "/probe",
      wires: [["c"]],
    },
    {
      id: "c",
      z: "a",
      type: "function",
      func: "msg.payload='healthy';return msg",
      wires: [["d"]],
    },
    { id: "d", z: "a", type: "http response", wires: [] },
  ];
  await Promise.all(
    ids.map((id) => call("command", { id, action: "deploy", flows })),
  );
  await Promise.all(ids.map((id) => until(id, ready)));
  const deployed = Date.now();
  await Promise.all(
    Array.from({ length: 30 }, async (_, i) =>
      assert.equal(
        await (
          await fetch("http://127.0.0.1:" + ports[i % 3] + "/probe")
        ).text(),
        "healthy",
      ),
    ),
  );
  t.diagnostic(
    JSON.stringify({
      boot: boot - start,
      deploy: deployed - boot,
      requests: Date.now() - deployed,
    }),
  );
});
