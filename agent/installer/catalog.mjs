import fs from "node:fs";
import path from "node:path";
import { createHash, X509Certificate } from "node:crypto";

export async function manifest(file, ca, runtimeSha256, agentVersion) {
  const digest = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
  const data = {
    agentVersion, runtimeSha256,
    ca: ca.fingerprint256,
    sha256: digest.digest("hex"),
    size: fs.statSync(file).size,
  };
  fs.writeFileSync(file + ".json", JSON.stringify(data));
}

export function installerTrust() {
  const local = path.join(process.env.STATE || ".state", "installer-public.pem");
  return process.env.FLOW_SIGN_PUBLIC || (fs.existsSync(local) ? local : null);
}

export function installers(pki, dir = "agent/target", trust = process.env.FLOW_SIGN_PUBLIC) {
  if (!pki || !fs.existsSync(dir)) return [];
  const ca = new X509Certificate(fs.readFileSync(path.join(pki, "ca.pem")));
  const result = [];
  for (const [os, label, ext] of [
    ["darwin", "macOS", "pkg"],
    ["win32", "Windows", "exe"],
    ["linux", "Linux", "run"],
  ]) {
    for (const arch of ["arm64", "x64"]) {
      for (const offline of [false, true]) {
        const name = "FlowAgent-" + os + "-" + arch + (offline ? "-offline" : "") + "." + ext;
        const file = path.join(dir, name);
        try {
          const {
            size,
            sha256,
            ca: pin,
          } = JSON.parse(fs.readFileSync(file + ".json"));
          const st = fs.lstatSync(file);
          if (
            pin === ca.fingerprint256 &&
            st.isFile() &&
            st.size === size &&
            /^[a-f0-9]{64}$/.test(sha256)
          )
          {
            const sig = file + ".sig";
            let signature;
            if (fs.existsSync(sig)) {
              const stat = fs.lstatSync(sig);
              if (!stat.isFile() || stat.size > 2048 || stat.size < 384) continue;
              signature = fs.readFileSync(sig, "base64");
            }
            if (trust && !signature) continue;
            result.push({ name, label: label + " " + arch, size, sha256, offline, signature });
          }
        } catch (e) {
          if (e.code !== "ENOENT")
            console.warn("Invalid installer metadata", name);
        }
      }
    }
  }
  return result;
}
