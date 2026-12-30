import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
export const read = (base, file) =>
  JSON.parse(fs.readFileSync(path.join(base, file)));
export const digest = (bytes, alg = "sha256", encoding = "hex") =>
  createHash(alg).update(bytes).digest(encoding);
export function entries(lock) {
  if (lock.lockfileVersion !== 3) throw Error("lockfile v3 required");
  return Object.entries(lock.packages)
    .filter(([key]) => key)
    .map(([key, m]) => {
      if (
        !key
          .split(/\/node_modules\//)
          .every((part, i) =>
            /^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(
              i ? part : part.replace(/^node_modules\//, ""),
            ),
          ) ||
        !key.startsWith("node_modules/") ||
        key.endsWith("/") ||
        !/^sha512-[A-Za-z0-9+/]{86}==$/.test(m.integrity) ||
        m.link ||
        m.hasInstallScript ||
        m.inBundle
      )
        throw Error("unsupported lock entry " + key);
      const name = key.split("node_modules/").at(-1);
      if (name === "node-red" || name.startsWith("@node-red/"))
        throw Error("runtime dependency prohibited");
      const hex = Buffer.from(m.integrity.slice(7), "base64").toString("hex");
      return { key, name, m, hex, file: hex.slice(0, 64) + ".tgz" };
    });
}
export function identity(base) {
  return (
    "pkg-" +
    digest(
      JSON.stringify(
        ["package.json", "package-lock.json", "review.json"].map((f) =>
          read(base, f),
        ),
      ),
    ).slice(0, 40)
  );
}
export function verify(base, name) {
  if (identity(base) !== name) throw Error("profile digest mismatch");
  for (const { m, file } of entries(read(base, "package-lock.json"))) {
    if (
      m.resolved !== "file:" + file ||
      "sha512-" +
        digest(fs.readFileSync(path.join(base, file)), "sha512", "base64") !==
        m.integrity
    )
      throw Error("package integrity mismatch");
  }
}
export function inventory(base, lock) {
  return entries(lock).flatMap(({ key, name, m }) => {
    if (m.optional && !fs.existsSync(path.join(base, key))) return [];
    const p = read(base, key + "/package.json");
    if (p.name !== name || p.version !== m.version)
      throw Error("installed version mismatch " + name);
    const red = p["node-red"] || {};
    for (const file of Object.values(red.nodes || {}))
      if (!fs.existsSync(path.join(base, key, file)))
        throw Error("missing node " + file);
    const types = new Set();
    for (const file of Object.values(red.nodes || {})) {
      const full = path.resolve(base, key, file);
      if (!full.startsWith(path.resolve(base, key) + path.sep))
        throw Error("invalid node path");
      if (fs.statSync(full).size <= 2 * 1024 * 1024)
        for (const match of fs
          .readFileSync(full, "utf8")
          .matchAll(/\.registerType\(\s*["']([^"']+)["']/g))
          types.add(match[1]);
    }
    return [
      {
        types: [...types],
        name,
        version: p.version,
        license: typeof p.license === "string" ? p.license : "UNKNOWN",
        requires: red.version || p.engines?.["node-red"] || "*",
        nodes: Object.keys(red.nodes || {}),
      },
    ];
  });
}
export function compatible(list, version) {
  if (list.every((x) => x.requires === "*")) return;
  const npm =
    process.platform === "win32"
      ? path.join(
          path.dirname(process.execPath),
          "node_modules/npm/bin/npm-cli.js",
        )
      : fs.realpathSync(
          execFileSync("which", ["npm"], { encoding: "utf8" }).trim(),
        );
  const semver = createRequire(npm)("semver");
  for (const p of list)
    if (!semver.satisfies(version, p.requires))
      throw Error(p.name + " requires Node-RED " + p.requires);
}

export const profileId = /^pkg-[a-f0-9]{40}$/;
export function packProfile(base, name) {
  if (!profileId.test(name)) throw Error("invalid profile");
  verify(base, name);
  const files = [
    "package.json",
    "package-lock.json",
    "review.json",
    ...entries(read(base, "package-lock.json")).map((e) => e.file),
  ];
  const data = {};
  for (const file of new Set(files))
    data[file] = fs.readFileSync(path.join(base, file), "base64");
  return { name, data };
}
export function installProfile(parent, { name, data }) {
  if (typeof name !== "string" || !profileId.test(name))
    throw Error("invalid profile");
  fs.mkdirSync(parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, ".pending-"));
  try {
    for (const [file, b64] of Object.entries(data)) {
      if (
        !/^(package(-lock)?\.json|review\.json|[a-f0-9]{64}\.tgz)$/.test(
          file,
        ) ||
        typeof b64 !== "string"
      )
        throw Error("invalid file");
      fs.writeFileSync(path.join(stage, file), Buffer.from(b64, "base64"), {
        flag: "wx",
      });
    }
    verify(stage, name);
    const pkg = read(stage, "package.json"),
      lock = read(stage, "package-lock.json"),
      review = read(stage, "review.json");
    if (
      !pkg.dependencies ||
      !Object.keys(pkg.dependencies).length ||
      Object.keys(pkg).some(
        (k) => !["name", "private", "dependencies"].includes(k),
      )
    )
      throw Error("invalid package metadata");
    const modules = entries(lock);
    for (const [n, v] of Object.entries(pkg.dependencies))
      if (
        !/^\d+\.\d+\.\d+$/.test(v) ||
        !modules.some((e) => e.key === "node_modules/" + n && e.m.version === v)
      )
        throw Error("missing dependency");
    if (
      !Array.isArray(review.inventory) ||
      !review.inventory.length ||
      review.inventory.some(
        (p) =>
          ![p.name, p.version, p.license].every((s) => typeof s === "string") ||
          (p.types && !Array.isArray(p.types)) ||
          (p.requires != null && typeof p.requires !== "string"),
      ) ||
      modules.some(
        (e) =>
          !e.m.optional &&
          !review.inventory.some(
            (p) => p.name === e.name && p.version === e.m.version,
          ),
      )
    )
      throw Error("invalid inventory");
    if (
      review.audit !== null &&
      ![review.audit?.high, review.audit?.critical, review.audit?.total].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      )
    )
      throw Error("invalid audit");
    if (
      typeof review.created !== "string" ||
      !Number.isFinite(Date.parse(review.created))
    )
      throw Error("invalid build time");
    fs.renameSync(stage, path.join(parent, name));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
