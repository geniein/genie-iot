import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import {
  identity,
  entries,
  compatible,
  digest,
  read,
} from "./agent/offline.mjs";
test("M19 closed network approval, install, integrity and previous installation", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "m19-"));
  t.after(() => fs.rmSync(cwd, { force: true, recursive: true }));
  const env = {
    ...process.env,
    npm_config_registry: "http://127.0.0.1:1",
    npm_config_cache: cwd + "/empty",
    FLOW_ALLOWED_LICENSES: "MIT",
  };
  const run = (script, ...args) =>
    execFileSync(
      process.execPath,
      [path.resolve("agent/" + script + ".mjs"), ...args],
      { env, cwd, encoding: "utf8", stdio: "pipe" },
    ).trim();
  const write = (f, data) =>
    fs.writeFileSync(cwd + "/" + f, JSON.stringify(data));
  write("package.json", {
    name: "test-node",
    version: "1.0.0",
    license: "MIT",
    "node-red": { nodes: { demo: "demo.js" }, version: ">=3" },
  });
  fs.writeFileSync(cwd + "/demo.js", "module.exports = function(){}");
  execFileSync("npm", ["pack", "--offline", "--ignore-scripts"], {
    env,
    cwd,
    stdio: "pipe",
  });
  const bytes = fs.readFileSync(cwd + "/test-node-1.0.0.tgz");
  const dep = {
    integrity: "sha512-" + digest(bytes, "sha512", "base64"),
    version: "1.0.0",
  };
  const pkg = { name: "test", dependencies: { "test-node": "1.0.0" } };
  const lock = {
    lockfileVersion: 3,
    packages: { "": pkg, "node_modules/test-node": dep },
  };
  const [{ file }] = entries(lock);
  dep.resolved = "file:" + file;
  fs.mkdirSync(cwd + "/src");
  fs.writeFileSync(cwd + "/src/" + file, bytes);
  write("src/package.json", pkg);
  write("src/package-lock.json", lock);
  write("src/review.json", { audit: null, inventory: [{ license: "MIT" }] });
  const id = identity(cwd + "/src");
  fs.renameSync(cwd + "/src", cwd + "/" + id);
  assert.throws(() => run("bundle", "approve", id, id), /audit policy/);
  env.FLOW_ALLOWED_LICENSES = "Apache-2.0";
  assert.throws(
    () => run("bundle", "approve", id, id, "--allow-unscanned"),
    /license policy/,
  );
  env.FLOW_ALLOWED_LICENSES = "MIT";
  const approved = run("bundle", "approve", id, id, "--allow-unscanned");
  const install = () =>
    run(
      "packages",
      id,
      cwd + "/device",
      path.resolve("agent/runtime/node_modules/node-red"),
    );
  const dir = install();
  assert.equal(read(dir, "inventory.json")[0].name, "test-node");
  assert.equal(install(), dir);
  fs.appendFileSync(approved + "/" + file, "!");
  assert.throws(install, /integrity mismatch/);
  assert.ok(fs.existsSync(dir + "/node_modules/test-node/demo.js"));
  assert.throws(
    () => compatible([{ name: "future", requires: ">=99" }], "4.1.20"),
    /requires/,
  );
  assert.throws(
    () =>
      entries({
        lockfileVersion: 3,
        packages: { "node_modules/node-red": dep },
      }),
    /prohibited/,
  );
});
