import S3rver from "s3rver";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { client, push, pull } from "./stream-backup.mjs";
test("M15 S3 multipart 129 MiB 암호화 복원 및 인증 실패", async (t) => {
  const dir = fs.mkdtempSync(".state-test-");
  const bucket = "flow-local";
  const mock = new S3rver({
    address: "127.0.0.1",
    port: 0,
    directory: dir,
    silent: true,
    configureBuckets: [{ name: bucket }],
  });
  const { port } = await mock.run();
  Object.assign(process.env, {
    AWS_ACCESS_KEY_ID: "S3RVER",
    AWS_SECRET_ACCESS_KEY: "S3RVER",
    FLOW_S3_ENDPOINT: "http://127.0.0.1:" + port,
  });
  const s3 = client(),
    file = dir + "/restored",
    key = randomBytes(32);
  t.after(async () => {
    s3.destroy();
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const a = createHash("sha256"),
    b = createHash("sha256");
  async function* data() {
    for (let i = 0; i < 129; i++) {
      const chunk = randomBytes(1024 * 1024);
      a.update(chunk);
      yield chunk;
    }
  }
  await push(s3, bucket, "backup", data(), key);
  await assert.rejects(
    pull(s3, bucket, "backup", file, randomBytes(32)),
    /authenticate/,
  );
  assert.equal(fs.existsSync(file), false);
  await pull(s3, bucket, "backup", file, key);
  for await (const chunk of fs.createReadStream(file)) b.update(chunk);
  assert.equal(a.digest("hex"), b.digest("hex"));
});

import { execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { connect } from "./storage.mjs";
import { hash } from "./fleet.mjs";
import path from "node:path";
test("M15 전용 스키마 pg_dump → S3 → pg_restore 목록 검증", async (t) => {
  const dir = fs.mkdtempSync(".state-test-"),
    bucket = "flow-dump";
  const schema = "flow_" + hash(path.resolve(dir)).slice(0, 20);
  const mock = new S3rver({
    address: "127.0.0.1",
    port: 0,
    directory: dir,
    silent: true,
    configureBuckets: [{ name: bucket }],
  });
  const { port } = await mock.run();
  const sql = await connect();
  await sql.query("CREATE SCHEMA " + schema);
  t.after(async () => {
    await sql.query("DROP SCHEMA " + schema + " CASCADE");
    await sql.end();
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await sql.query("CREATE TABLE " + schema + ".probe (id int)");
  const file = dir + "/restored",
    key = dir + "/key";
  fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
  const env = {
    ...process.env,
    STATE: dir,
    AWS_ACCESS_KEY_ID: "S3RVER",
    AWS_SECRET_ACCESS_KEY: "S3RVER",
    FLOW_S3_ENDPOINT: "http://127.0.0.1:" + port,
    FLOW_S3_BUCKET: bucket,
    FLOW_BACKUP_KEY_FILE: key,
  };
  for (const mode of ["dump", "pull"])
    await promisify(execFile)(
      process.execPath,
      ["stream-backup.mjs", mode, "fixture", file],
      { env },
    );
  const list = execFileSync(
    "docker",
    ["compose", "exec", "-T", "db", "pg_restore", "-l"],
    { input: fs.readFileSync(file), encoding: "utf8" },
  );
  assert.ok(list.includes(schema + " probe"));
});
