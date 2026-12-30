import fs from "node:fs";
import { sign, createPublicKey } from "node:crypto";
import { digest, verifyPackage } from "./agent/software-package.mjs";
const [app, version, arch, runtime, file] = process.argv.slice(2);
const key = fs.readFileSync(process.env.SIGNING_KEY_FILE);
const bytes = fs.readFileSync(file);
const manifest = {
  format: "flow-linux-v1",
  app,
  version,
  arch,
  runtime,
  size: bytes.length,
  sha256: digest(bytes),
};
const bundle = {
  manifest,
  signature: sign(null, Buffer.from(JSON.stringify(manifest)), key).toString(
    "base64",
  ),
  data: bytes.toString("base64"),
};
verifyPackage(
  bundle,
  createPublicKey(key).export({ type: "spki", format: "pem" }),
);
process.stdout.write(JSON.stringify(bundle));
