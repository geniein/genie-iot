import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
const target = process.argv[2] || process.platform;
if (!["linux", "win32"].includes(target))
  throw Error("대상 플랫폼을 linux 또는 win32로 지정하세요.");
const exe = target === "win32" ? "flow-agent.exe" : "flow-agent";
const source = process.argv[3] || "agent/target/release/" + exe;
const arch = process.argv[4] || process.arch;
if (!["arm64", "x64"].includes(arch)) throw Error("arch");
const binary = fs.readFileSync(source);
if (
  target === "linux"
    ? binary.toString("ascii", 1, 4) !== "ELF" ||
      binary.readUInt16LE(18) !== (arch === "arm64" ? 183 : 62)
    : binary.toString("ascii", 0, 2) !== "MZ" ||
      binary.readUInt16LE(binary.readUInt32LE(60) + 4) !==
        (arch === "arm64" ? 0xaa64 : 0x8664)
)
  throw Error("대상 플랫폼과 바이너리가 다릅니다.");
const dir = fs.mkdtempSync(".state-test-bundle-");
try {
  const out = path.resolve(
    "agent/target",
    "flow-agent-" + target + "-" + arch + ".tar.gz",
  );
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.mkdirSync(dir + "/agent/target/release", { recursive: true });
  fs.writeFileSync(dir + "/agent/target/release/" + exe, binary, {
    mode: 0o755,
  });
  for (const file of [
    "agent/flow-agent@.service",
    "agent/install-linux.sh",
    "agent/install-windows.ps1",
    "agent/SERVICE.md",
  ])
    fs.copyFileSync(file, dir + "/" + file);
  fs.mkdirSync(dir + "/agent/profiles");
  for (const item of fs.readdirSync("agent/profiles", {
    withFileTypes: true,
  })) {
    if (!item.isDirectory() || !/^[\w-]+$/.test(item.name)) continue;
    const base = "/agent/profiles/" + item.name;
    fs.mkdirSync(dir + base, { recursive: true });
    for (const file of [
      "package.json",
      "package-lock.json",
      ...fs
        .readdirSync("." + base)
        .filter((f) => f === "review.json" || /^[a-f0-9]{64}\.tgz$/.test(f)),
    ])
      fs.copyFileSync("." + base + "/" + file, dir + base + "/" + file);
  }
  execFileSync("tar", ["--format=ustar", "-czf", out, "-C", dir, "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  console.log(out);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
