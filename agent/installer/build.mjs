import { manifest } from "./catalog.mjs";
import fs from "node:fs";
import path from "node:path";
import { createHash, X509Certificate, createPublicKey } from "node:crypto";
import { execFileSync } from "node:child_process";
const cross = process.platform === "linux" && process.env.WINDOWS_NODE_DIR;
const platform = cross ? "win32" : process.platform,
  win = platform === "win32",
  mac = platform === "darwin";
if (
  !["darwin", "linux", "win32"].includes(platform) ||
  !["x64", "arm64"].includes(process.arch) ||
  process.versions.node.split(".")[0] !== "24"
)
  throw Error("Node.js 24 on x64 or arm64 required");
const exe = win ? ".exe" : "";
const read = (f) => fs.readFileSync(f, "utf8");
const run = (file, args, opts = {}) =>
  execFileSync(file, args, { stdio: "inherit", ...opts });
const env = process.env;
const offline = env.FLOW_OFFLINE === "1";
const macSign = mac && env.FLOW_MAC_SIGN;
const winSign = win && env.FLOW_WIN_THUMBPRINT;
if (macSign && !env.PKG_SIGN) throw Error("PKG_SIGN required");
if (winSign && (cross || !/^[a-f0-9]{40}$/i.test(winSign))) throw Error("Use a Windows signing host and certificate thumbprint");
function signWindows(file) {
  const args = ["sign", "/sha1", winSign, "/fd", "SHA256"];
  if (env.FLOW_TIMESTAMP_URL) args.push("/tr", env.FLOW_TIMESTAMP_URL, "/td", "SHA256");
  run("signtool", [...args, file]);
  run("signtool", ["verify", "/pa", "/v", file]);
}
const ca = new X509Certificate(
  read(
    env.FLOW_CA || path.join(env.FLOW_PKI_DIR || ".state/device-pki", "ca.pem"),
  ),
);
if (!ca.ca || Date.parse(ca.validTo) <= Date.now()) throw Error("Invalid CA");
const base = path.resolve(env.FLOW_INSTALLER_DIR || "agent/target"),
  id = "FlowAgent-" + platform + "-" + (cross ? "x64" : process.arch) + (offline ? "-offline" : "");
fs.mkdirSync(base, { recursive: true });
const tmp = fs.mkdtempSync(path.join(base, "stage-"));
let root = path.join(tmp, "runtime");
const copy = (src, to = src) => {
  const dst = path.join(root, to);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true });
};
try {
  const binary = "agent/target/release/flow-agent" + exe;
  if (cross)
    for (const file of [binary, path.join(cross, "node.exe"), env.WINSW]) {
      const buf = fs.readFileSync(file);
      if (
        buf.toString("ascii", 0, 2) !== "MZ" ||
        buf.readUInt16LE(buf.readUInt32LE(60) + 4) !== 0x8664
      )
        throw Error("Expected x64 PE: " + file);
    }
  const version = cross
    ? "flow-agent " +
      read("agent/Cargo.toml").match(/^version\s*=\s*"(.*?)"/m)[1]
    : execFileSync(path.resolve(binary), ["--version"], {
        encoding: "utf8",
      }).trim();
  if (!/^flow-agent \d+\.\d+\.\d+$/.test(version)) throw Error("Agent version");
  for (const f of ["package.json", "package-lock.json"]) {
    copy("agent/runtime/" + f);

  }
  copy(
    cross ? path.join(cross, "node.exe") : process.execPath,
    "bin/node" + exe,
  );
  const nodeDir = cross || path.dirname(process.execPath);
  const npm = path.resolve(
    nodeDir,
    win ? "node_modules/npm" : "../lib/node_modules/npm",
  );
  copy(npm, "bin/node_modules/npm");
  copy(
    env.NODE_LICENSE || path.resolve(nodeDir, win ? "LICENSE" : "../LICENSE"),
    "NODE-LICENSE",
  );
  run(
    process.execPath,
    [
      cross
        ? "/usr/local/lib/node_modules/npm/bin/npm-cli.js"
        : path.join(npm, "bin/npm-cli.js"),
      "ci",
      ...(cross ? ["--os=win32", "--cpu=x64", "--no-bin-links"] : []),
      "--ignore-scripts",
      "--no-bin-links",
      "--omit=dev",
      "--no-audit",
      "--no-fund",
    ],
    { cwd: path.join(root, "agent/runtime") },
  );
  // Pin the optional runtime separately from the device installer.
  const pack = path.join(tmp, "runtime.tgz");
  run("tar", ["-chzf", pack, "-C", root, "bin", "agent", "NODE-LICENSE"], {
    env: { ...env, COPYFILE_DISABLE: "1" },
  });
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(pack)) hash.update(chunk);
  const digest = hash.digest("hex");
  fs.renameSync(pack, path.join(base, digest + ".fpruntime"));
  root = path.join(tmp, "payload");
  copy(binary);
  const staged = path.join(root, binary);
  if (macSign) {
    run("codesign", ["--force", "--options", "runtime", "--timestamp", "--sign", macSign, staged]);
    run("codesign", ["--verify", "--strict", staged]);
  }
  if (winSign) signWindows(staged);
  if (offline) {
    const name = digest + ".fpruntime";
    copy(path.join(base, name), "inbox/" + name);
  }
  fs.writeFileSync(path.join(root, "runtime.sha256"), digest);
  for (const f of ["package.json", "package-lock.json"]) copy("agent/profiles/random/" + f);
  console.log("Optional Node-RED runtime", digest + ".fpruntime");
  fs.writeFileSync(path.join(root, "ca.pem"), ca.toString());
  if (env.UPDATE_PUBLIC_KEY || env.UPDATE_SOURCE) {
    const key = createPublicKey(read(env.UPDATE_PUBLIC_KEY));
    if (
      key.asymmetricKeyType !== "ed25519" ||
      new URL(env.UPDATE_SOURCE).protocol !== "https:"
    )
      throw Error("Invalid update configuration");
    fs.writeFileSync(
      path.join(root, "update.pub"),
      key.export({ format: "pem", type: "spki" }),
    );
    fs.writeFileSync(path.join(root, "update.url"), env.UPDATE_SOURCE);
  }
  const out = path.join(base, id + (win ? ".exe" : mac ? ".pkg" : ".run"));
  if (win) {
    copy(env.WINSW, "FlowAgent.exe");
    copy(
      env.WINSW_LICENSE || path.join(path.dirname(env.WINSW), "WinSW-LICENSE"),
      "WinSW-LICENSE",
    );
    copy("agent/installer/windows.ps1", "install.ps1");
    const flag = cross ? "-D" : "/D";
    run("makensis", [
      flag + "ROOT=" + root,
      flag + "OUT=" + out,
      path.resolve("agent/installer/windows.nsi"),
    ]);
  } else {
    const scripts = path.join(tmp, "scripts");
    fs.mkdirSync(scripts);
    const archive = path.join(scripts, "payload.tar.gz");
    run("tar", ["-czf", archive, "-C", root, "."], {
      env: { ...env, COPYFILE_DISABLE: "1" },
    });
    const install = read("agent/installer/unix.sh");
    if (mac) {
      fs.writeFileSync(path.join(scripts, "postinstall"), install, {
        mode: 0o755,
      });
      run("pkgbuild", [
        "--nopayload",
        "--scripts",
        scripts,
        "--identifier",
        "org.flowplatform.agent",
        "--version",
        version.split(" ")[1],
        ...(env.PKG_SIGN ? ["--sign", env.PKG_SIGN] : []),
        out,
      ]);
    } else {
      fs.writeFileSync(out, install + "\n__PAYLOAD__\n", { mode: 0o755 });
      fs.appendFileSync(out, fs.readFileSync(archive));
    }
  }
  if (winSign) signWindows(out);
  if (mac && env.PKG_SIGN) run("pkgutil", ["--check-signature", out]);
  await manifest(out, ca, digest, version.split(" ")[1]);
  console.log(out, version, "CA", ca.fingerprint256);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
