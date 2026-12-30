import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import fs from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { backupKey } from "./seal.mjs";
import { schema } from "./storage.mjs";
export function client() {
  const endpoint = process.env.FLOW_S3_ENDPOINT;
  if (endpoint) {
    const url = new URL(endpoint);
    if (
      url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["127.0.0.1", "localhost"].includes(url.hostname)
      )
    )
      throw Error("HTTPS endpoint required");
  }
  return new S3Client({
    endpoint,
    forcePathStyle: !!endpoint,
    region: process.env.AWS_REGION || "us-east-1",
    requestChecksumCalculation: "WHEN_REQUIRED",
  });
}
async function* encrypt(source, key, name) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from("FP15/" + name));
  yield Buffer.concat([Buffer.from("FP15"), iv]);
  for await (const chunk of source) yield cipher.update(chunk);
  yield cipher.final();
  yield cipher.getAuthTag();
}
async function* decrypt(source, key, name) {
  let buf = Buffer.alloc(0),
    cipher;
  for await (const chunk of source) {
    buf = Buffer.concat([buf, chunk]);
    if (!cipher && buf.length >= 16) {
      if (!buf.subarray(0, 4).equals(Buffer.from("FP15")))
        throw Error("Invalid backup");
      cipher = createDecipheriv("aes-256-gcm", key, buf.subarray(4, 16));
      cipher.setAAD(Buffer.from("FP15/" + name));
      buf = buf.subarray(16);
    }
    if (cipher && buf.length > 16) {
      yield cipher.update(buf.subarray(0, -16));
      buf = buf.subarray(-16);
    }
  }
  if (!cipher || buf.length !== 16) throw Error("Incomplete backup");
  cipher.setAuthTag(buf);
  yield cipher.final();
}
export async function push(s3, Bucket, Key, source, key) {
  const Body = Readable.from(encrypt(source, key, Key), { objectMode: false });
  try {
    return await new Upload({
      client: s3,
      params: { Bucket, Key, Body },
      queueSize: 2,
      partSize: 8 * 1024 * 1024,
    }).done();
  } finally {
    Body.destroy();
  }
}
export async function pull(s3, Bucket, Key, file, key) {
  const temp = file + "." + randomBytes(12).toString("hex") + ".part";
  const { Body } = await s3.send(new GetObjectCommand({ Bucket, Key }));
  try {
    await pipeline(
      decrypt(Body, key, Key),
      fs.createWriteStream(temp, { flags: "wx", mode: 0o600 }),
    );
    await fs.promises.link(temp, file);
  } finally {
    Body.destroy();
    await fs.promises.rm(temp, { force: true });
  }
}
async function* dump() {
  if (process.env.DATABASE_URL) throw Error("Local Compose DB only");
  const child = spawn(
    "docker",
    [
      "compose",
      "exec",
      "-T",
      "db",
      "pg_dump",
      "-U",
      "flow",
      "-Fc",
      "--no-owner",
      "-n",
      schema,
      "flow",
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const exit = once(child, "close");
  try {
    yield* child.stdout;
    if ((await exit)[0] !== 0) throw Error("pg_dump failed");
  } finally {
    if (child.exitCode === null) child.kill();
  }
}
if (import.meta.main) {
  const [mode, name, file] = process.argv.slice(2);
  const bucket = process.env.FLOW_S3_BUCKET,
    key = backupKey();
  if (
    !bucket ||
    !name ||
    !["push", "pull", "dump"].includes(mode) ||
    (!file && mode !== "dump")
  )
    throw Error(
      "FLOW_S3_BUCKET + push OBJECT FILE | pull OBJECT NEW_FILE | dump OBJECT",
    );
  const s3 = client();
  try {
    if (mode === "pull") await pull(s3, bucket, name, file, key);
    else
      await push(
        s3,
        bucket,
        name,
        mode === "dump" ? dump() : fs.createReadStream(file),
        key,
      );
  } finally {
    s3.destroy();
  }
}
