// Executed locally on a trusted build host. A profile name is immutable.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
const [name, ...packages] = process.argv.slice(2);
if (
  name?.startsWith("pkg-") ||
  !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(name || "") ||
  !packages.length
)
  throw Error("profile name and package@x.y.z required");
const parent = path.resolve(process.env.FLOW_PROFILE_OUT || "agent/profiles");
fs.mkdirSync(parent, { recursive: true });
const directory = path.resolve(parent, name);
if (fs.existsSync(directory)) throw Error("Choose a new profile name");
const dependencies = Object.create(null);
for (const item of packages) {
  const m =
    /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)@(\d+\.\d+\.\d+)$/.exec(
      item,
    );
  if (
    !m ||
    m[1] === "node-red" ||
    m[1].startsWith("@node-red/") ||
    dependencies[m[1]]
  )
    throw Error("Use distinct npm names with exact versions");
  dependencies[m[1]] = m[2];
}
const tmp = fs.mkdtempSync(path.join(parent, ".new-"));
try {
  fs.writeFileSync(
    tmp + "/package.json",
    JSON.stringify(
      { name: "flow-" + name, private: true, dependencies },
      null,
      2,
    ),
  );
  execFileSync(
    process.execPath,
    [
      process.env.npm_execpath ||
        path.join(
          path.dirname(process.execPath),
          "node_modules/npm/bin/npm-cli.js",
        ),
      "install",
      "--package-lock-only",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    { cwd: tmp, stdio: "inherit", timeout: 90000 },
  );
  const lock = JSON.parse(fs.readFileSync(tmp + "/package-lock.json"));
  for (const [key, pkg] of Object.entries(lock.packages))
    if (key && (!pkg.integrity || !pkg.resolved?.startsWith("https://")))
      throw Error("HTTPS and integrity metadata required");
  fs.renameSync(tmp, directory);
  console.log(directory);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
