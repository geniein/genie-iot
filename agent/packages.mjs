// Only the machine administrator can supply dependency profiles.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
const [name, root] = process.argv.slice(2);
if (!/^[a-zA-Z0-9_-]{1,48}$/.test(name)) throw Error("invalid profile");
const local = path.resolve("agent/profiles", name);
const base =
  name.startsWith("pkg-") && !fs.existsSync(local)
    ? path.resolve(root, "approved", name)
    : local;
const lock = fs.readFileSync(base + "/package-lock.json");
const pkg = fs.readFileSync(base + "/package.json");
const offline = name.startsWith("pkg-");
const data = JSON.parse(lock);
if (offline) verify(base, name);
const dir = path.join(
  root,
  "packages",
  offline ? name : createHash("sha256").update(lock).update(pkg).digest("hex"),
);
import { verify, inventory, compatible, entries, read } from "./offline.mjs";
function inspect(folder) {
  const list = inventory(folder, data);
  const runtime = process.argv[4] || "agent/runtime/node_modules/node-red";
  compatible(list, read(runtime, "package.json").version);
  return list;
}
if (!fs.existsSync(dir + "/.ready")) {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const stage = fs.mkdtempSync(path.join(path.dirname(dir), ".install-"));
  try {
    fs.writeFileSync(stage + "/package-lock.json", lock);
    fs.writeFileSync(stage + "/package.json", pkg);
    if (offline)
      for (const { file } of entries(data))
        fs.copyFileSync(path.join(base, file), path.join(stage, file));
    execFileSync(
      process.platform === "win32" ? process.execPath : "npm",
      [
        ...(process.platform === "win32"
          ? [
              path.join(
                path.dirname(process.execPath),
                "node_modules/npm/bin/npm-cli.js",
              ),
            ]
          : []),
        "ci",
        "--engine-strict",
        ...(offline
          ? ["--offline", "--cache", path.resolve(stage, ".cache")]
          : []),
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--omit=dev",
      ],
      { cwd: stage, timeout: 90000 },
    );

    const list = inspect(stage);
    fs.writeFileSync(stage + "/inventory.json", JSON.stringify(list));
    fs.writeFileSync(stage + "/.ready", "ok");
    fs.renameSync(stage, dir);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
} else {
  const list = inspect(dir);
  if (!fs.existsSync(dir + "/inventory.json"))
    fs.writeFileSync(dir + "/inventory.json", JSON.stringify(list));
}
process.stdout.write(dir);
