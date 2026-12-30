import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
import { CHUNK, digest, verifyRelease } from "./agent/software-package.mjs";
import { materialize } from "./agent/delivery.mjs";
test("조각 재개, 로컬 승인, 서명 및 경로 검사", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pem = publicKey.export({ format: "pem", type: "spki" });
  const bytes = Buffer.alloc(CHUNK + 5, 3);
  const manifest = {
    format: "flow-release-v2",
    platform: process.platform,
    arch: process.arch,
    runtime: "host",
    version: "1.0.0",
    app: "demo",
    entry: "bin/demo.exe",
    size: bytes.length,
    sha256: digest(bytes),
    files: [{ name: "bin/demo.exe", size: bytes.length }],
    chunks: [digest(bytes.subarray(0, CHUNK)), digest(bytes.subarray(CHUNK))],
  };
  const signed = (m) => ({
    manifest: m,
    signature: sign(null, Buffer.from(JSON.stringify(m)), privateKey).toString(
      "base64",
    ),
  });
  const bundle = signed(manifest);
  const approval = verifyRelease(bundle, pem);
  const rule = { runtime: "host", approvals: [] };
  const calls = [];
  const get = async (_, i) => {
    calls.push(i);
    if (calls.length === 2) throw Error();
    return {
      data: bytes.subarray(i * CHUNK, (i + 1) * CHUNK).toString("base64"),
    };
  };
  const run = () =>
    materialize(
      { ...manifest, approval },
      bundle,
      rule,
      pem,
      root,
      fs.mkdtempSync(root + "/out-"),
      get,
    );
  await assert.rejects(run, /승인/);
  rule.approvals = [approval];
  const space = t.mock.method(fs, "statfsSync", () => ({
    bavail: 0,
    bsize: 4096,
  }));
  await assert.rejects(run, { space: true });
  space.mock.restore();
  assert.deepEqual(calls, []);
  await assert.rejects(run, { retryable: true });
  assert.deepEqual(fs.readFileSync(await run()), bytes);
  assert.deepEqual(calls, [0, 1, 1]);
  assert.throws(() =>
    verifyRelease(
      { ...bundle, manifest: { ...manifest, version: "2.0.0" } },
      pem,
    ),
  );
  assert.throws(
    () =>
      verifyRelease(
        signed({
          ...manifest,
          files: [{ name: "../invalid", size: bytes.length }],
        }),
        pem,
      ),
    /경로/,
  );
});
