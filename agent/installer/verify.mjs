import {signFile,verifiedBytes} from "./signature.mjs";
import { createHash, X509Certificate } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const dir = process.argv[2];
const ca = new X509Certificate(fs.readFileSync(process.env.FLOW_CA ||
  path.join(process.env.FLOW_PKI_DIR || ".state/device-pki", "ca.pem")));
async function verify(file, digest, size) {
  const full = path.join(dir, file);
  const stat = fs.lstatSync(full);
  assert(stat.isFile() && stat.size > 0, file);
  if (size !== undefined) assert.equal(stat.size, size, file);
  const hash = createHash("sha256");
  for await (const data of fs.createReadStream(full)) hash.update(data);
  assert.equal(hash.digest("hex"), digest, file);
}
const files = fs.readdirSync(dir).filter(f => /^FlowAgent-(darwin|linux|win32)-(arm64|x64)(-offline)?\.(pkg|run|exe)$/.test(f));
assert(files.length, "No installers");
for (const file of files) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, file + ".json")));
  if(process.env.FLOW_EXPECT_AGENT) assert.equal(meta.agentVersion,process.env.FLOW_EXPECT_AGENT,file);
  assert.equal(meta.ca, ca.fingerprint256, file);
  assert(Number.isSafeInteger(meta.size), file);
  assert.match(meta.runtimeSha256, /^[a-f0-9]{64}$/);
  await verify(file, meta.sha256, meta.size);
  await verify(meta.runtimeSha256 + ".fpruntime", meta.runtimeSha256);
  const full = path.join(dir, file);
  if (process.argv.includes("--sign")) {
    if (!process.env.FLOW_SIGN_KEY || !process.env.FLOW_SIGN_PUBLIC) throw Error("Signing key pair required");
    signFile(full, fs.readFileSync(process.env.FLOW_SIGN_KEY));
    signFile(full+".json", fs.readFileSync(process.env.FLOW_SIGN_KEY));
  }
  if (process.env.FLOW_SIGN_PUBLIC)
    await verifiedBytes(full, fs.readFileSync(full + ".sig", "base64"), process.env.FLOW_SIGN_PUBLIC);
  if(process.env.FLOW_EXPECT_AGENT || (meta.agentVersion && process.env.FLOW_SIGN_PUBLIC)) {
    assert(process.env.FLOW_SIGN_PUBLIC,"Trusted public key required");
    await verifiedBytes(full+".json",fs.readFileSync(full+".json.sig","base64"),process.env.FLOW_SIGN_PUBLIC);
  }
  console.log("Verified", file, meta.size, "bytes");
}
