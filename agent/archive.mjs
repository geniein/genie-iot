import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import http from "node:http";
import { fileURLToPath } from "node:url";
export const files = ["flows_cred.json", ".config.runtime.json"];
export const dirs = ["context", "lib", "user-files", "files"];
const max = 24 * 1024 * 1024;
export function validate(entries) {
  if (!Array.isArray(entries) || entries.length > 4096)
    throw Error("파일 개수 초과");
  let bytes = 0;
  const names = new Set();
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2)
      throw Error("파일 항목 오류");
    const [key, b64] = entry;
    if (
      typeof key !== "string" ||
      typeof b64 !== "string" ||
      key.length > 512 ||
      names.has(key) ||
      b64.length % 4 !== 0
    )
      throw Error("파일 형식 오류");
    names.add(key);
    const parts = key.split("/");
    if (
      !(files.includes(key) || (dirs.includes(parts[0]) && parts.length > 1)) ||
      parts.some(
        (p) =>
          !p ||
          p === "." ||
          p === ".." ||
          /[\\:\x00-\x1f]/.test(p) ||
          /[. ]$/.test(p),
      )
    )
      throw Error("파일 경로 오류");
    const data = Buffer.from(b64, "base64");
    bytes += data.length;
    if (bytes > max || data.toString("base64") !== b64)
      throw Error("파일 크기 또는 인코딩 오류");
    if (files.includes(key)) JSON.parse(data.toString("utf8"));
  }
  return bytes;
}
export function collect(root) {
  const out = [];
  let bytes = 0;
  function visit(key) {
    const full = path.join(root, key);
    const st = fs.lstatSync(full, { throwIfNoEntry: false });
    if (!st) return;
    if (st.isDirectory() && !files.includes(key)) {
      for (const n of fs.readdirSync(full)) visit(key + "/" + n);
      return;
    }
    if (
      !st.isFile() ||
      st.nlink !== 1 ||
      bytes + st.size > max ||
      out.length >= 4096
    )
      throw Error("지원하지 않는 파일");
    const fd = fs.openSync(
      full,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
    );
    try {
      const actual = fs.fstatSync(fd);
      if (
        actual.ino !== st.ino ||
        actual.dev !== st.dev ||
        actual.size !== st.size
      )
        throw Error("파일 변경");
      const buf = fs.readFileSync(fd);
      const end = fs.fstatSync(fd);
      if (end.size !== st.size || end.mtimeMs !== st.mtimeMs)
        throw Error("백업 중 파일 변경");
      bytes += buf.length;
      out.push([key, buf.toString("base64")]);
    } finally {
      fs.closeSync(fd);
    }
  }
  for (const key of [...files, ...dirs]) visit(key);
  validate(out);
  return out;
}
export function install(root, entries, job) {
  validate(entries);
  if (!/^[a-f0-9]{48}$/.test(job)) throw Error("작업 ID 오류");
  const previous = path.join(root, ".before-" + job);
  if (fs.existsSync(previous + "/.complete")) return;
  const staging = fs.mkdtempSync(path.join(root, ".incoming-"));
  const moved = [],
    added = [];
  try {
    for (const [key, b64] of entries) {
      const file = path.join(staging, key);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, Buffer.from(b64, "base64"), {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
    }
    fs.mkdirSync(previous, { mode: 0o700 });
    for (const key of [...files, ...dirs]) {
      const dest = path.join(root, key);
      if (fs.lstatSync(dest, { throwIfNoEntry: false })) {
        fs.renameSync(dest, path.join(previous, key));
        moved.push(key);
      }
      if (fs.existsSync(path.join(staging, key))) {
        fs.renameSync(path.join(staging, key), dest);
        added.push(key);
      }
    }
    fs.writeFileSync(previous + "/.complete", "ok", {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
  } catch (e) {
    for (const key of added)
      fs.renameSync(path.join(root, key), path.join(staging, key));
    for (const key of moved)
      fs.renameSync(path.join(previous, key), path.join(root, key));
    if (moved.length && !fs.readdirSync(previous).length)
      fs.rmdirSync(previous);
    throw e;
  } finally {
    fs.rmSync(staging, { force: true, recursive: true });
  }
}
export function request(job, phase, entries, signal) {
  const env = process.env;
  const remote = !!env.MQTT_HOST;
  const read = (p) => (p ? fs.readFileSync(p) : undefined);
  return new Promise((resolve, reject) => {
    const req = (remote ? https : http).request(
      {
        hostname: env.MQTT_HOST || "127.0.0.1",
        port: remote ? env.EDITOR_TLS_PORT || 9443 : env.PORT || 3100,
        ...(remote
          ? {
              ca: read(env.MQTT_CA),
              cert: read(env.DEVICE_CERT),
              key: read(env.DEVICE_KEY),
            }
          : {}),
        method: "POST",
        path:
          phase === "software"
            ? "/software-sync"
            : phase === "runtime"
              ? "/runtime-release"
              : phase === "package"
                ? "/runtime-package"
                : "/runtime-data",
        headers: { authorization: "Bearer " + env.DEVICE_TOKEN },
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
          : AbortSignal.timeout(phase === "runtime" ? 180000 : 30000),
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on("data", (b) => {
          if (
            (size += b.length) >
            (phase === "runtime" ? 128 : 36) * 1024 * 1024
          )
            res.destroy(Error("크기 초과"));
          else chunks.push(b);
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            if (res.statusCode !== 200)
              throw Object.assign(
                Error(
                  phase === "software"
                    ? "소프트웨어 요청 거부"
                    : "백업 요청 거부",
                ),
                { status: res.statusCode },
              );
            resolve(
              phase === "runtime"
                ? Buffer.concat(chunks)
                : JSON.parse(Buffer.concat(chunks)),
            );
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify({ job, phase, entries }));
  });
}
if (path.resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  const [mode, job, root] = process.argv.slice(2);
  let installed = false;
  try {
    if (mode === "package") {
      const { installProfile } = await import("./offline.mjs");
      const bundle = await request(job, "package");
      if (bundle.name !== job) throw Error("패키지 ID 불일치");
      installProfile(path.join(root, "approved"), bundle);
    } else if (mode === "capture") await request(job, "upload", collect(root));
    else if (mode === "restore") {
      const { entries } = await request(job, "download");
      install(root, entries, job);
      installed = true;
      await request(job, "installed");
    }
  } catch {
    if (!installed && mode !== "package")
      await request(job, "failed").catch(() => {});
    process.exitCode = 1;
  }
}
