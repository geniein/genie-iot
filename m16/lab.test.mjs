import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "./simulate.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
test("M16 invalid load limits are rejected before opening a database", async () => {
  for (const args of [
    [0],
    [10001],
    [1, 1],
    [1, 10, 2],
    [1, 10, 1, -1],
    ["invalid"],
  ])
    await assert.rejects(run("", args), /Invalid workload/);
});
test(
  "M16 isolated TLS roundtrip, duplicate command and cleanup",
  { timeout: 60000 },
  () => {
    const cmd = (...args) =>
      execFileSync("docker", args, { encoding: "utf8" }).trim();
    const original = cmd("context", "show");
    const schemas = () =>
      cmd(
        "--context",
        "colima-m16",
        "exec",
        "flow-m16-db-1",
        "psql",
        "-U",
        "lab",
        "-d",
        "m16",
        "-Atc",
        "SELECT nspname FROM pg_namespace WHERE nspname LIKE 'flow_%' ORDER BY 1",
      );
    const before = schemas();
    const stdout = execFileSync(
      process.execPath,
      ["m16/lab.mjs", "run", "12", "10", "5", "0"],
      { encoding: "utf8", timeout: 45000 },
    );
    const r = JSON.parse(stdout.trim().split("\n").at(-1));
    assert.equal(r.passed, true);
    assert.equal(r.metrics.connected, 12);
    assert.equal(r.metrics.confirmed, 5);
    assert.equal(r.metrics.applied, 5);
    assert.equal(r.metrics.timeouts, 0);
    assert.equal(cmd("context", "show"), original);
    assert.equal(schemas(), before);
    assert.ok(!fs.existsSync(".m16/lock"));
    assert.ok(fs.existsSync("recordings/m16/" + r.runId + "/result.json"));
  },
);
