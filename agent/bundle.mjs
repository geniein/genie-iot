import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import {
  read,
  packProfile,
  entries,
  identity,
  verify,
  inventory,
  compatible,
} from "./offline.mjs";
const [action, source, ...flags] = process.argv.slice(2);
const profiles = path.resolve("agent/profiles");
function publish(src, parent, name) {
  verify(src, name);
  fs.mkdirSync(parent, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(parent, ".stage-"));
  try {
    for (const f of new Set([
      "package.json",
      "package-lock.json",
      "review.json",
      ...entries(read(src, "package-lock.json")).map((e) => e.file),
    ]))
      fs.copyFileSync(path.join(src, f), path.join(tmp, f));
    verify(tmp, name);
    const dest = path.join(parent, name);
    fs.renameSync(tmp, dest);
    console.log(dest);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
if (action === "export") {
  const id = path.basename(source);
  fs.writeFileSync(id + ".flowpkg", JSON.stringify(packProfile(source, id)), {
    flag: "wx",
  });
  console.log(id + ".flowpkg");
} else if (action === "approve") {
  const name = path.basename(source);
  if (!/^pkg-[a-f0-9]{40}$/.test(name) || flags[0] !== name)
    throw Error("confirm the reviewed profile ID");
  verify(source, name);
  const review = read(source, "review.json");
  if (
    review.audit?.high ||
    review.audit?.critical ||
    (!review.audit && !flags.includes("--allow-unscanned"))
  )
    throw Error("audit policy failed");
  const allowed = process.env.FLOW_ALLOWED_LICENSES?.split(",");
  if (allowed && review.inventory.some((p) => !allowed.includes(p.license)))
    throw Error("license policy failed");
  publish(source, profiles, name);
} else if (action === "build") {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "flow-build-"));
  try {
    const pkg = read(source, "package.json"),
      lock = read(source, "package-lock.json");
    const items = entries(lock);
    if (
      !items.length ||
      items.some(({ m }) => {
        const u = new URL(m.resolved);
        return (
          u.protocol !== "https:" ||
          u.username ||
          u.password ||
          u.search ||
          u.hash
        );
      })
    )
      throw Error("expected HTTPS npm tarballs");
    for (const [n, v] of Object.entries(pkg.dependencies))
      if (
        !/^\d+\.\d+\.\d+$/.test(v) ||
        lock.packages["node_modules/" + n]?.version !== v
      )
        throw Error("exact dependency missing " + n);
    const write = (file, obj) =>
      fs.writeFileSync(path.join(tmp, file), JSON.stringify(obj, null, 2));
    write("package.json", {
      name: pkg.name,
      private: true,
      dependencies: pkg.dependencies,
    });
    write("package-lock.json", lock);
    function npm(...args) {
      return spawnSync(
        "npm",
        [...args, "--ignore-scripts", "--omit=dev", "--cache", tmp + "/cache"],
        { cwd: tmp, encoding: "utf8", timeout: 120000, maxBuffer: 16000000 },
      );
    }
    const r = npm("ci", "--no-audit", "--no-fund", "--engine-strict");
    if (r.status !== 0) throw Error(r.stderr || "npm ci failed");
    const list = inventory(tmp, lock);
    compatible(
      list,
      read("agent/runtime", "package.json").dependencies["node-red"],
    );
    let audit = null;
    if (flags.includes("--audit")) {
      const result = npm("audit", "--json");
      audit = JSON.parse(result.stdout).metadata?.vulnerabilities;
      if (!audit || ![0, 1].includes(result.status))
        throw Error("audit unavailable");
    }
    for (const { hex, file, m } of items) {
      fs.copyFileSync(
        tmp +
          "/cache/_cacache/content-v2/sha512/" +
          hex.slice(0, 2) +
          "/" +
          hex.slice(2, 4) +
          "/" +
          hex.slice(4),
        tmp + "/" + file,
      );
      m.resolved = "file:" + file;
    }
    write("package-lock.json", lock);
    write("review.json", {
      inventory: list,
      audit,
      created: new Date().toISOString(),
    });
    publish(
      tmp,
      process.env.FLOW_PACKAGE_OUT || ".state/package-inbox",
      identity(tmp),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
} else throw Error("build <source> [--audit] or approve <directory> <id>");
