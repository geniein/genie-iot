import fs from "node:fs";
import path from "node:path";
import { createHmac, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";
import { seal, open } from "./seal.mjs";
const size = 4 * 1024 * 1024;
export function blocks(file, key) {
  const root = path.resolve(path.dirname(file), ".flow-blocks");
  const stats = { bytes: 0, added: 0, reused: 0 };
  function read(id) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw Error("조각 ID 오류");
    return Buffer.from(
      open(
        key,
        "block/" + id,
        fs.readFileSync(path.join(root, id)),
        6 * 1024 * 1024,
      ),
      "base64",
    );
  }
  function save(buf) {
    stats.bytes += buf.length;
    const id = createHmac("sha256", key).update(buf).digest("hex");
    const dest = path.join(root, id);
    if (fs.existsSync(dest)) {
      if (!read(id).equals(buf)) throw Error("조각 불일치");
      stats.reused++;
    } else {
      const tmp = path.join(root, randomUUID());
      try {
        fs.writeFileSync(
          tmp,
          seal(key, "block/" + id, buf.toString("base64")),
          { flag: "wx", mode: 0o600, flush: true },
        );
        fs.linkSync(tmp, dest);
        stats.added++;
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
    return id;
  }
  async function store(source) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const ids = [],
      buf = Buffer.allocUnsafe(size);
    let n = 0;
    for await (const part of source) {
      for (let offset = 0; offset < part.length;) {
        const len = Math.min(size - n, part.length - offset);
        part.copy(buf, n, offset, offset + len);
        n += len;
        offset += len;
        if (n === size) {
          ids.push(save(buf));
          n = 0;
        }
      }
    }
    if (n) ids.push(save(buf.subarray(0, n)));
    return ids;
  }
  function* load(ids) {
    if (typeof ids === "string") {
      yield Buffer.from(ids, "base64");
      return;
    }
    for (const id of ids) yield read(id);
  }
  function verify(data) {
    for (const ids of [
      data.dump,
      ...data.files.map((x) => x[1]),
      ...data.volumes.map((x) => x.body),
    ]) {
      if (!Array.isArray(ids)) throw Error("조각 목록 오류");
      for (const id of ids) read(id);
    }
  }
  return { store, load, verify, stats, root };
}
export async function dockerStream(args, output, input) {
  const p = spawn("docker", args, {
    stdio: [input ? "pipe" : "ignore", input ? "ignore" : "pipe", "inherit"],
  });
  const done = once(p, "close").then(([code]) => {
    if (code !== 0) throw Error("Docker 백업 또는 복구 실패");
  });
  try {
    return (
      await Promise.all([
        done,
        input ? pipeline(input, p.stdin) : output(p.stdout),
      ])
    )[1];
  } catch (e) {
    p.kill();
    throw e;
  }
}
