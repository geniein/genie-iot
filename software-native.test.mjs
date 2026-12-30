import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign, randomUUID } from "node:crypto";
import { digest } from "./agent/software-package.mjs";
import { manager } from "./agent/software.mjs";
test("서명한 Linux ELF 실행 및 격리 확인", async (t) => {
  const bytes = execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "-i",
      "rust:1.94-slim-bookworm",
      "sh",
      "-ec",
      "rustc -C strip=symbols -o /tmp/demo - && cat /tmp/demo",
    ],
    {
      input:
        'fn main(){println!("native-ok");std::thread::sleep(std::time::Duration::from_secs(60));}',
      maxBuffer: 8 * 1024 * 1024,
    },
  );
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const image = execFileSync(
    "docker",
    ["image", "inspect", "--format", "{{.Id}}", "node:24-bookworm-slim"],
    { encoding: "utf8" },
  ).trim();
  const manifest = {
    format: "flow-linux-v1",
    app: "sensor",
    version: "1.0.0",
    runtime: "native",
    arch: process.arch,
    sha256: digest(bytes),
    size: bytes.length,
  };
  const bundle = {
    manifest,
    signature: sign(
      null,
      Buffer.from(JSON.stringify(manifest)),
      privateKey,
    ).toString("base64"),
    data: bytes.toString("base64"),
  };
  const token = randomUUID();
  const w = manager(
    {
      publicKey: publicKey.export({ type: "spki", format: "pem" }),
      apps: { sensor: { image, runtime: "native" } },
    },
    token,
    async () => bundle,
  );
  t.after(() => w.cleanup());
  const job = { ...manifest, revision: "one", target: "sample", running: true };
  assert.equal(
    (await w.apply({ ...job, sha256: "invalid", revision: "bad" })).status,
    "failed",
  );
  const result = await w.apply(job);
  assert.match(result.logs, /native-ok/);
  const id = execFileSync(
    "docker",
    [
      "ps",
      "--filter",
      "label=flow.owner=" + digest(token).slice(0, 24),
      "--format",
      "{{.ID}}",
    ],
    { encoding: "utf8" },
  ).trim();
  const [c] = JSON.parse(execFileSync("docker", ["inspect", id]));
  assert.equal(c.Config.User, "65532:65532");
  assert.equal(c.HostConfig.ReadonlyRootfs, true);
  assert.equal(c.HostConfig.NetworkMode, "none");
  assert.equal(c.HostConfig.PidsLimit, 64);
  assert.equal(c.Mounts[0].RW, false);
  assert.equal(
    c.Config.Env.some((x) => x.includes(token)),
    false,
  );
});
