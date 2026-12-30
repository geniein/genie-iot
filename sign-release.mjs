import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash, sign, createPublicKey } from "node:crypto";
import { digest, CHUNK, verifyRelease } from "./agent/software-package.mjs";
const [app, version, platform, arch, runtime, input, entry, out] =
  process.argv.slice(2);
if (!out)
  throw Error("app version platform arch runtime file entry output-prefix");
const key = fs.readFileSync(process.env.SIGNING_KEY_FILE);
const payload = out + ".flowbin";
if (fs.existsSync(payload) || fs.existsSync(out + ".json"))
  throw Error("출력 파일이 이미 있습니다.");
const files = JSON.parse(
  execFileSync(process.env.PYTHON || "python3", [
    fileURLToPath(new URL("./prepare-release.py", import.meta.url)),
    input,
    payload,
  ]),
);
const hash = createHash("sha256"),
  chunks = [];
for await (const b of fs.createReadStream(payload, { highWaterMark: CHUNK })) {
  hash.update(b);
  chunks.push(digest(b));
}
const manifest = {
  format: "flow-release-v2",
  app,
  version,
  platform,
  arch,
  runtime,
  files,
  entry,
  size: fs.statSync(payload).size,
  sha256: hash.digest("hex"),
  chunks,
};
const bundle = {
  manifest,
  signature: sign(null, Buffer.from(JSON.stringify(manifest)), key).toString(
    "base64",
  ),
};
const approval = verifyRelease(
  bundle,
  createPublicKey(key).export({ format: "pem", type: "spki" }),
);
fs.writeFileSync(out + ".json", JSON.stringify(bundle), { flag: "wx" });
console.log(approval);
