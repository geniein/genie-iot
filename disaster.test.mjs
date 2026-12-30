import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { token, hash } from "./fleet.mjs";
import { initializePKI } from "./identity.mjs";
import { seal, open, backupKey } from "./seal.mjs";
import pg from "pg";
test("M14 PostgreSQL·CA·호스팅 데이터·Docker 볼륨 격리 복구", async (t) => {
  const dir = fs.mkdtempSync(".state-test-dr-");
  process.env.STATE = dir;
  process.env.FLOW_PKI_DIR = dir + "/device-pki";
  process.env.FLOW_BACKUP_KEY_FILE = dir + "/key";
  const { initialize, connect, schema } = await import("./storage.mjs");
  const docker = (...args) =>
    execFileSync("docker", args, { encoding: "utf8" }).trim();
  const dr = (...args) =>
    execFileSync(process.execPath, ["disaster.mjs", ...args], {
      encoding: "utf8",
      stdio: "pipe",
    });
  const admin = token(),
    key = token(),
    volumeId = token(),
    id = token();
  const db = "flow_recovery_" + token().slice(0, 14);
  const volumes = ["fp-data-" + volumeId];
  let target;
  t.after(async () => {
    await target?.end();
    const sql = await connect();
    await sql.query("DROP DATABASE IF EXISTS " + db);
    await sql.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    await sql.end();
    for (const v of volumes) docker("volume", "rm", v);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  docker("volume", "create", volumes[0]);
  const volume = (v, ...cmd) =>
    docker(
      "run",
      "--rm",
      "--network",
      "none",
      "--user",
      "1000:1000",
      "-v",
      v + ":/data",
      "--entrypoint",
      "sh",
      "flow-platform-runtime:0.7",
      "-c",
      ...cmd,
    );
  volume(volumes[0], "echo volume-test >/data/probe");
  initializePKI(process.env.FLOW_PKI_DIR, "127.0.0.1");
  dr("init");
  fs.writeFileSync(
    dir + "/db.json",
    JSON.stringify({
      admin,
      devices: [
        {
          id,
          key: hash(key),
          hostKey: key,
          driver: "docker",
          volumeId,
          name: "runtime",
          env: {},
          versions: [],
          generation: 1,
          running: false,
        },
      ],
    }),
  );
  const root = key.slice(0, 16);
  fs.mkdirSync(dir + "/" + root);
  fs.writeFileSync(
    dir + "/" + root + "/runtime-state.json",
    JSON.stringify({ stable: { volumeId }, active: false }),
  );
  const { sql } = await initialize();
  await sql.query("INSERT INTO encrypted_archives VALUES($1,$2,$3)", [
    id,
    seal(backupKey(), "sample", { probe: "stored" }),
    Date.now(),
  ]);
  const file = dir + "/backup.flowdr",
    dest = dir + "/new";
  assert.throws(() => dr("create", file));
  const pkg = "aaaabbbb-1111-4222-8555-111122223333";
  fs.mkdirSync(dir + "/software");
  await sql.query("INSERT INTO catalog(id,data) VALUES($1,$2)", [
    pkg,
    {
      kind: "software",
      id: pkg,
      payload: JSON.stringify({ sha256: hash("demo") }),
    },
  ]);
  const v2 = pkg.replace("aaaabbbb", "bbbbcccc");
  const manifest = JSON.stringify({
    format: "flow-release-v2",
    chunks: [hash("test")],
    size: 4,
  });
  await sql.query("INSERT INTO catalog(id,data) VALUES($1,$2)", [
    v2,
    { kind: "software", id: v2, payload: manifest, approval: hash(manifest) },
  ]);
  const root2 = dir + "/software/" + v2;
  fs.mkdirSync(root2);
  fs.writeFileSync(root2 + "/manifest.json", manifest);
  fs.writeFileSync(root2 + "/0", "test");
  await sql.end();
  assert.throws(() => dr("create", file));
  fs.writeFileSync(dir + "/software/" + pkg, "demo");
  fs.writeFileSync(root2 + "/0", "oops");
  assert.throws(() => dr("create", file));
  fs.writeFileSync(root2 + "/0", "test");
  t.diagnostic(dr("create", file));
  t.diagnostic(dr("verify", file));
  const large = dir + "/" + root + "/large";
  fs.writeFileSync(large, "header");
  fs.truncateSync(large, 129 * 1024 * 1024);
  t.diagnostic(dr("create-stream", file + ".v2"));
  assert.match(dr("create-stream", file + ".next"), /reused: [1-9]/);
  dr("verify", file + ".v2");
  t.diagnostic(
    dr("restore", process.env.TEST_DR_LEGACY ? file : file + ".v2", dest, db),
  );
  if (!process.env.TEST_DR_LEGACY)
    assert.equal(
      fs.statSync(dest + "/.state/" + root + "/large").size,
      129 * 1024 * 1024,
    );
  const blockDir = dir + "/.flow-blocks/";
  const first = open(
    backupKey(),
    "flow-disaster-v1",
    fs.readFileSync(file + ".v2"),
  ).dump[0];
  fs.truncateSync(blockDir + first, 1);
  assert.throws(() => dr("verify", file + ".v2"));
  assert.equal(
    fs.readFileSync(dest + "/.state/software/" + pkg, "utf8"),
    "demo",
  );
  assert.equal(
    fs.readFileSync(dest + "/.state/software/" + v2 + "/0", "utf8"),
    "test",
  );
  target = new pg.Client({
    host: "127.0.0.1",
    port: 55432,
    user: "flow",
    database: db,
    password: process.env.POSTGRES_PASSWORD,
  });
  await target.connect();
  const { settings } = (
    await target.query("SELECT settings FROM flow_main.instances")
  ).rows[0];
  assert.notEqual(settings.volumeId, volumeId);
  volumes.push("fp-data-" + settings.volumeId);
  assert.equal(volume(volumes[1], "cat /data/probe"), "volume-test");
  assert.equal(
    JSON.parse(
      fs.readFileSync(dest + "/.state/" + root + "/runtime-state.json"),
    ).stable.volumeId,
    settings.volumeId,
  );
  assert.deepEqual(
    fs.readFileSync(dest + "/.state/device-pki/ca.key"),
    fs.readFileSync(dir + "/device-pki/ca.key"),
  );
  assert.equal(
    (await target.query("SELECT admin FROM flow_main.config")).rows[0].admin,
    admin,
  );
  assert.equal(
    open(
      backupKey(),
      "sample",
      (await target.query("SELECT sealed FROM flow_main.encrypted_archives"))
        .rows[0].sealed,
    ).probe,
    "stored",
  );
});
