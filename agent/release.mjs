// Publish on a trusted build host. The signing key is never sent to the Agent.
import fs from "node:fs";
import path from "node:path";
import { createHash, createPrivateKey, sign } from "node:crypto";
import { pathToFileURL } from "node:url";
export const validVersion = (v) =>
  typeof v === "string" &&
  /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(v);
export const digest = (data) => createHash("sha256").update(data).digest("hex");
export function publish(
  binary,
  version,
  folder,
  privateKey,
  platform = process.platform,
  arch = process.arch,
) {
  if (
    !validVersion(version) ||
    !["darwin", "linux", "win32"].includes(platform) ||
    !["arm64", "x64"].includes(arch)
  )
    throw Error("invalid target");
  const key = createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== "ed25519") throw Error("Ed25519 key required");
  const data = fs.readFileSync(binary);
  const manifest = {
    format: 1,
    component: "flow-agent",
    version,
    platform,
    arch,
    size: data.length,
    sha256: digest(data),
    expires: Date.now() + 30 * 86400000,
  };
  const payload = Buffer.from(JSON.stringify(manifest));
  const signature = sign(null, payload, key);
  const dir = path.join(folder, platform + "-" + arch, version);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + "/flow-agent", data, { flag: "wx" });
  fs.writeFileSync(
    dir + "/release.json",
    JSON.stringify({
      payload: payload.toString("base64"),
      signature: signature.toString("base64"),
    }),
    { flag: "wx" },
  );
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [binary, version, folder, platform, arch] = process.argv.slice(2);
  publish(
    binary,
    version,
    folder,
    fs.readFileSync(process.env.SIGNING_KEY_FILE),
    platform,
    arch,
  );
}
