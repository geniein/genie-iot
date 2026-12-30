import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { collect, install, request } from "./archive.mjs";
const hash = (b) => createHash("sha256").update(b).digest("hex");
function check(ok, msg) {
  if (!ok) throw Error(msg);
}
export async function stage(root, sha, version) {
  check(
    /^[a-f0-9]{64}$/.test(sha) && /^\d+\.\d+\.\d+$/.test(version),
    "버전 정보 오류",
  );
  const dir = path.join(root, "runtimes"),
    dest = path.join(dir, sha);
  const verify = (folder) => {
    const red = path.join(folder, "node_modules/node-red");
    const pkg = JSON.parse(fs.readFileSync(path.join(red, "package.json")));
    check(
      pkg.name === "node-red" &&
        pkg.version === version &&
        fs.statSync(path.join(red, "red.js")).isFile(),
      "런타임 검증 실패",
    );
  };
  if (fs.existsSync(dest)) {
    verify(dest);
    return;
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const offline = path.join(
    process.env.FLOW_RUNTIME_INBOX || path.join(root, "inbox"),
    sha + ".nrpack",
  );
  const bytes = fs.existsSync(offline)
    ? fs.readFileSync(offline)
    : await request(sha, "runtime");
  check(hash(bytes) === sha, "런타임 SHA-256 불일치");
  const { pkg, lock, files } = JSON.parse(bytes);
  check(
    lock.lockfileVersion === 3 &&
      pkg.dependencies["node-red"] === version &&
      lock.packages["node_modules/node-red"].version === version,
    "버전 불일치",
  );
  const tmp = fs.mkdtempSync(path.join(dir, ".prepare-"));
  try {
    for (const [key, m] of Object.entries(lock.packages)) {
      if (!key || m.inBundle) continue;
      const file = hash(m.integrity) + ".tgz";
      check(
        m.resolved === "file:" + file &&
          !m.link &&
          key.startsWith("node_modules/") &&
          !key.includes("..") &&
          !key.includes("\\"),
        "외부 의존성 차단",
      );
      const blob = Buffer.from(files[file], "base64");
      check(
        "sha512-" + createHash("sha512").update(blob).digest("base64") ===
          m.integrity,
        "의존성 검증 실패",
      );
      fs.writeFileSync(path.join(tmp, file), blob);
    }
    fs.writeFileSync(tmp + "/package.json", JSON.stringify(pkg));
    fs.writeFileSync(tmp + "/package-lock.json", JSON.stringify(lock));
    const win = process.platform === "win32";
    execFileSync(
      win ? process.execPath : "npm",
      [
        ...(win
          ? [
              path.join(
                path.dirname(process.execPath),
                "node_modules/npm/bin/npm-cli.js",
              ),
            ]
          : []),
        "ci",
        "--offline",
        "--cache",
        tmp + "/.cache",
        "--engine-strict",
        "--ignore-scripts",
        "--omit=dev",
        "--no-audit",
        "--no-fund",
        "--no-bin-links",
      ],
      {
        cwd: tmp,
        timeout: 180000,
        env: {
          PATH: process.env.PATH,
          HOME: tmp,
          ...(win
            ? { SystemRoot: process.env.SystemRoot, TEMP: tmp, TMP: tmp }
            : {}),
        },
      },
    );
    verify(tmp);
    fs.rmSync(tmp + "/.cache", { recursive: true, force: true });
    for (const file of fs.readdirSync(tmp))
      if (file.endsWith(".tgz")) fs.unlinkSync(path.join(tmp, file));
    fs.renameSync(tmp, dest);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
export function backup(root, id) {
  check(/^[a-f0-9]{48}$/.test(id), "작업 ID 오류");
  const target = path.join(root, "runtime-backups", id);
  if (fs.existsSync(target)) return;
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const data = {
    entries: collect(root),
    flows: JSON.parse(fs.readFileSync(root + "/flows.json", "utf8")),
  };
  fs.writeFileSync(target + ".tmp", JSON.stringify(data), {
    mode: 0o600,
    flush: true,
  });
  fs.renameSync(target + ".tmp", target);
}
export function restore(root, id) {
  check(/^[a-f0-9]{48}$/.test(id), "작업 ID 오류");
  const data = JSON.parse(
    fs.readFileSync(path.join(root, "runtime-backups", id)),
  );
  install(root, data.entries, hash("restore-" + id).slice(0, 48));
}
if (path.resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  const [mode, root, id, version] = process.argv.slice(2);
  if (mode === "stage") await stage(root, id, version);
  else if (mode === "backup") backup(root, id);
  else if (mode === "restore") restore(root, id);
  else throw Error("작업 오류");
}
