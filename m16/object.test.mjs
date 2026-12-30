import { test } from "node:test";
import assert from "node:assert/strict";
import { lab, docker, ctx } from "./env.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { client, push, pull } from "../stream-backup.mjs";
import {
  CreateBucketCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
} from "@aws-sdk/client-s3";
const image =
  "bitnamilegacy/minio@sha256:451fe6858cb770cc9d0e77ba811ce287420f781c7c1b806a386f6896471a349c";
test(
  "M16 isolated MinIO multipart, interruption, authentication and DB restore",
  { timeout: 180000 },
  async (t) => {
    lab();
    const dir = fs.mkdtempSync(".m16/s3-"),
      id = randomBytes(6).toString("hex"),
      name = "m16-minio-" + id,
      src = "m16src" + id,
      dest = "m16dest" + id;
    const key = randomBytes(32),
      bucket = "lab-" + id;
    const db = (args, input) =>
      execFileSync(
        "docker",
        ["--context", ctx, "exec", "-i", "flow-m16-db-1", ...args],
        { input },
      );
    const sql = (database, q) =>
      db([
        "psql",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "lab",
        "-d",
        database,
        "-Atc",
        q,
      ])
        .toString()
        .trim();
    const secret = randomBytes(32).toString("hex");
    const cid = docker(
      "run",
      "-d",
      "--rm",
      "--name",
      name,
      "-p",
      "127.0.0.1::9000",
      "-e",
      "MINIO_ROOT_USER=labuser",
      "-e",
      "MINIO_ROOT_PASSWORD=" + secret,
      "--entrypoint",
      "/opt/bitnami/minio/bin/minio",
      image,
      "server",
      "/tmp/data",
    );
    t.after(() => {
      try {
        docker("rm", "-fv", cid);
      } catch {}
      fs.rmSync(dir, { recursive: true, force: true });
      for (const n of [src, dest]) sql("m16", "DROP DATABASE IF EXISTS " + n);
    });
    const endpoint = "http://" + docker("port", cid, "9000");
    Object.assign(process.env, {
      AWS_ACCESS_KEY_ID: "labuser",
      AWS_SECRET_ACCESS_KEY: secret,
      FLOW_S3_ENDPOINT: endpoint,
    });
    const s = client();
    t.after(() => s.destroy());
    for (let i = 0; i < 40; i++) {
      try {
        if ((await fetch(endpoint + "/minio/health/ready")).ok) break;
      } catch {}
      await wait(250);
    }
    await s.send(new CreateBucketCommand({ Bucket: bucket }));
    async function* interrupt() {
      for (let i = 0; i < 20; i++) yield randomBytes(1048576);
      throw Error("fixture interrupted");
    }
    await assert.rejects(
      push(s, bucket, "interrupted", interrupt(), key),
      /fixture interrupted/,
    );
    await assert.rejects(
      s.send(new HeadObjectCommand({ Bucket: bucket, Key: "interrupted" })),
      (e) => e.$metadata.httpStatusCode === 404,
    );
    assert.equal(
      (await s.send(new ListMultipartUploadsCommand({ Bucket: bucket })))
        .Uploads?.length || 0,
      0,
    );
    for (const size of [129, 1024]) {
      const a = createHash("sha256"),
        b = createHash("sha256"),
        file = dir + "/" + size;
      async function* generate() {
        for (let n = 0; n < size; n++) {
          const data = randomBytes(1048576);
          a.update(data);
          yield data;
        }
      }
      await push(s, bucket, String(size), generate(), key);
      if (size === 129) {
        await assert.rejects(
          pull(s, bucket, String(size), file, randomBytes(32)),
          /authenticate/,
        );
        assert.ok(!fs.existsSync(file));
      }
      await pull(s, bucket, String(size), file, key);
      for await (const chunk of fs.createReadStream(file)) b.update(chunk);
      assert.equal(a.digest("hex"), b.digest("hex"));
      fs.unlinkSync(file);
      t.diagnostic(size + " MiB OK");
    }
    for (const n of [src, dest]) sql("m16", "CREATE DATABASE " + n);
    sql(src, fs.readFileSync("schema.sql", "utf8"));
    sql(
      src,
      "INSERT INTO command_receipts VALUES('lab','abc','test','{\"count\":2}',9999999999999)",
    );
    sql(
      src,
      `INSERT INTO organizations VALUES ('lab');
 INSERT INTO projects(team,name) VALUES('lab','app');
 INSERT INTO device_groups VALUES ('lab','app','field');
 INSERT INTO instances(id,team,project,group_name,name,key_hash,generation,running,env,settings)
 VALUES ('d0','lab','app','field','edge','fixture',3,true,'{}','{}');
 INSERT INTO agent_queues VALUES('d0','[{"action":"stop","status":"waiting","base":3}]',1000)`,
    );
    await push(
      s,
      bucket,
      "db",
      [db(["pg_dump", "-U", "lab", "-Fc", "-d", src])],
      key,
    );
    await pull(s, bucket, "db", dir + "/db", key);
    db(
      ["pg_restore", "-U", "lab", "-e", "-d", dest],
      fs.readFileSync(dir + "/db"),
    );
    assert.equal(
      sql(dest, "SELECT entries FROM agent_queues"),
      sql(src, "SELECT entries FROM agent_queues"),
    );
    assert.equal(
      sql(dest, "SELECT result->>'count' FROM command_receipts"),
      "2",
    );
  },
);
