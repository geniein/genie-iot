import { blocks, dockerStream } from "./backup-blocks.mjs";
import { pipeline } from "node:stream/promises";
import { digest, verifyChunk } from "./agent/software-package.mjs";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { connect, schema } from "./storage.mjs";
import { hash, token } from "./fleet.mjs";
import { backupKey, seal, open } from "./seal.mjs";
const [action, file, dest, dbName] = process.argv.slice(2);
const keyPath = process.env.FLOW_BACKUP_KEY_FILE || ".secrets/archive.key";
const streaming = action === "create-stream";
let repo;
const limit = 128 * 1024 * 1024;
const run = (args, input) =>
  execFileSync("docker", args, {
    input,
    timeout: 120000,
    maxBuffer: limit,
    stdio: ["pipe", "pipe", "pipe"],
  });
const pg = (args, input) =>
  run(["compose", "exec", "-T", "db", ...args], input);
const label = "flow-disaster-v1";
const ensure = (x, msg) => {
  if (!x) throw Error(msg);
};
function volume(name, bytes) {
  ensure(
    /^fp-(data-[a-f0-9]{48}|red-[a-f0-9]{24}-data)$/.test(name),
    "볼륨 이름 오류",
  );
  if (bytes)
    run(["volume", "create", "--label", "io.flowplatform.managed=true", name]);
  else {
    run(["volume", "inspect", name]);
    ensure(
      !run(["ps", "-q", "--filter", "volume=" + name]).length,
      "실행 중인 볼륨입니다.",
    );
  }
  const args = [
    "run",
    "--rm",
    "-i",
    "--pull=never",
    "--network",
    "none",
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--user",
    "1000:1000",
    "--mount",
    "type=volume,source=" + name + ",target=/data" + (bytes ? "" : ",readonly"),
    "--entrypoint",
    "tar",
    "flow-platform-runtime:0.7",
    bytes ? "-xf" : "-cf",
    "-",
    "-C",
    "/data",
    ...(bytes ? ["--no-same-owner"] : ["."]),
  ];
  if (streaming) return dockerStream(args, repo.store);
  if (Array.isArray(bytes)) return dockerStream(args, null, repo.load(bytes));
  return run(args, bytes);
}
async function create() {
  ensure(!fs.existsSync(file), "기존 파일을 덮어쓸 수 없습니다.");
  const key = backupKey(keyPath);
  repo = blocks(file, key);
  const sql = await connect();
  try {
    ensure(
      (
        await sql.query("select pg_try_advisory_lock(hashtext($1)) as ok", [
          schema,
        ])
      ).rows[0].ok,
      "먼저 서버를 중지하세요.",
    );
    const devices = (
      await sql.query("SELECT id,settings FROM " + schema + ".instances")
    ).rows;
    const backups = (
      await sql.query(
        "SELECT data FROM " +
          schema +
          ".catalog WHERE data->>'kind'='backup' AND data->>'volume'='true'",
      )
    ).rows;
    const industrial=process.env.FLOW_KIT_INDUSTRIAL==="1";
    if(industrial)ensure((await sql.query("SELECT to_regclass('flow_industrial.models') IS NOT NULL AS ok")).rows[0].ok,
      "산업 데이터 스키마를 확인하세요.");
    const pgArgs = ["pg_dump", "-U", "flow", "-Fc", "-n", schema,...(industrial?["-n","flow_industrial"]:[]), "flow"];
    const dump = streaming
      ? await dockerStream(
          ["compose", "exec", "-T", "db", ...pgArgs],
          repo.store,
        )
      : pg(pgArgs);
    const data = {
      schema,industrial,
      created: Date.now(),
      format: streaming ? 2 : 1,
      dump: streaming ? dump : dump.toString("base64"),
      files: [],
      volumes: [],
    };
    let total = dump.length;
    async function add(src, target, bounded = false) {
      ensure(
        path.resolve(src) !== repo.root,
        "조각 저장소는 백업 대상 밖에 두세요.",
      );
      const s = fs.lstatSync(src);
      if (s.isDirectory()) {
        for (const item of fs.readdirSync(src))
          if (
            !["node_modules", "packages", "agent.lock", ".npm"].includes(item)
          )
            await add(path.join(src, item), target + "/" + item);
      } else {
        ensure(
          s.isFile() && s.nlink === 1,
          "링크 또는 특수 파일은 백업할 수 없습니다.",
        );
        ensure(streaming || (total += s.size) <= limit, "128 MiB 초과");
        ensure(
          fs.realpathSync(src) !== fs.realpathSync(keyPath),
          "암호화 키는 백업 대상 밖에 보관하세요.",
        );
        if (bounded)
          ensure(s.size <= 16 * 1024 * 1024, "패키지 조각 크기 오류");
        const bytes = bounded || !streaming ? fs.readFileSync(src) : null;
        data.files.push([
          target,
          streaming
            ? await repo.store(bytes ? [bytes] : fs.createReadStream(src))
            : bytes.toString("base64"),
        ]);
        return bytes;
      }
    }
    const state = process.env.STATE || ".state";
    if(industrial){
      const spool=path.join(state,"industrial-spool");
      if(fs.existsSync(spool))for(const f of fs.readdirSync(spool)){
        if(f.endsWith(".batch"))await add(path.join(spool,f),".state/industrial-spool/"+f);
      }
    }
    const packages = (
      await sql.query(
        "SELECT data FROM " +
          schema +
          ".catalog WHERE data->>'kind'='software'",
      )
    ).rows;
    for (const { data: pkg } of packages) {
      ensure(/^[a-f0-9-]{36}$/.test(pkg.id), "패키지 ID 오류");
      const root = path.join(state, "software", pkg.id);
      const rel = ".state/software/" + pkg.id;
      const expected = JSON.parse(pkg.payload);
      if (expected.format === "flow-release-v2") {
        ensure(fs.lstatSync(root).isDirectory(), "패키지 경로 오류");
        const bytes = await add(
          path.join(root, "manifest.json"),
          rel + "/manifest.json",
          true,
        );
        ensure(digest(bytes) === pkg.approval, "매니페스트 불일치");
        const manifest = JSON.parse(bytes);
        for (let i = 0; i < manifest.chunks.length; i++) {
          verifyChunk(
            manifest,
            i,
            await add(path.join(root, String(i)), rel + "/" + i, true),
          );
        }
      } else {
        const bytes = await add(root, rel, true);
        ensure(digest(bytes) === expected.sha256, "패키지 손상");
      }
    }
    data.packageCount = packages.length;
    const ca = process.env.FLOW_PKI_DIR || path.join(state, "device-pki");
    if (fs.existsSync(ca)) await add(ca, ".state/device-pki");
    if (process.env.FLOW_ALERT_FILE)
      await add(process.env.FLOW_ALERT_FILE, "alerts.json");
    const profileRoot = path.join(state, "profiles");
    const shared = fs.lstatSync("agent/profiles").isSymbolicLink();
    if (shared) ensure(fs.realpathSync("agent/profiles") === fs.realpathSync(profileRoot), "패키지 경로 오류");
    await add(shared ? profileRoot : "agent/profiles", "agent/profiles");
    async function saveVolume(name, meta) {
      const bytes = await volume(name);
      ensure(streaming || (total += bytes.length) <= limit, "128 MiB 초과");
      data.volumes.push({
        ...meta,
        body: streaming ? bytes : bytes.toString("base64"),
      });
    }
    for (const { id, settings: d } of devices) {
      ensure(
        !d.transfer && !d.migration?.active,
        "진행 중인 작업을 먼저 완료하세요.",
      );
      if (!d.hostKey) continue;
      const rel =
        (d.runtimeDir ? "migration-" + d.runtimeDir + "/" : "") +
        d.hostKey.slice(0, 16);
      ensure(
        /^(migration-[a-f0-9]+\/)?[a-f0-9]{16}$/.test(rel),
        "런타임 경로 오류",
      );
      const root = path.resolve(state, rel);
      await add(root, ".state/" + rel);
      if (d.driver === "docker")
        await saveVolume(
          d.volumeId
            ? "fp-data-" + d.volumeId
            : "fp-red-" + hash(root).slice(0, 24) + "-data",
          { instance: id, rel },
        );
    }
    for (const { data: b } of backups)
      await saveVolume("fp-data-" + b.id, { backup: b.id });
    if (streaming) console.log(repo.stats);
    const blob = seal(key, label, data);
    fs.writeFileSync(file, blob, { mode: 0o600, flag: "wx", flush: true });
    console.log(
      "백업 완료",
      devices.length,
      "대",
      data.files.length,
      "개 파일",
      data.volumes.length,
      "개 볼륨",
      blob.length,
      "bytes",
    );
  } finally {
    await sql.end();
  }
}
async function restore(data) {
  ensure(
    !fs.existsSync(dest) && /^flow_recovery_[a-z0-9_]{1,40}$/.test(dbName),
    "새 경로와 flow_recovery_로 시작하는 새 DB 이름이 필요합니다.",
  );
  ensure(/^flow_(main|[0-9a-f]{20})$/.test(data.schema), "스키마 오류");
  pg(["createdb", "-U", "flow", dbName]);
  const args = [
    "pg_restore",
    "-U",
    "flow",
    "--single-transaction",
    "--no-owner",
    "--no-privileges",
    "-d",
    dbName,
  ];
  if (data.format === 2)
    await dockerStream(
      ["compose", "exec", "-T", "db", ...args],
      null,
      repo.load(data.dump),
    );
  else pg(args, Buffer.from(data.dump, "base64"));
  fs.mkdirSync(dest, { mode: 0o700 });
  const statements = [];
  if (data.schema !== "flow_main")
    statements.push("ALTER SCHEMA " + data.schema + " RENAME TO flow_main");
  for (const [rel, bytes] of data.files) {
    ensure(
      rel
        .split("/")
        .every((s) => s && s !== ".." && s !== "." && !/[\\:]/.test(s)),
      "경로 오류",
    );
    const f = path.join(dest, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    if (data.format === 2)
      await pipeline(
        repo.load(bytes),
        fs.createWriteStream(f, { flags: "wx", mode: 0o600 }),
      );
    else
      fs.writeFileSync(f, Buffer.from(bytes, "base64"), {
        flag: "wx",
        mode: 0o600,
      });
  }
  for (const item of data.volumes) {
    const id = token();
    await volume(
      "fp-data-" + id,
      data.format === 2 ? item.body : Buffer.from(item.body, "base64"),
    );
    if (item.instance) {
      ensure(
        /^[a-f0-9]{48}$/.test(item.instance) &&
          /^(migration-[a-f0-9]+\/)?[a-f0-9]{16}$/.test(item.rel),
        "인스턴스 ID 오류",
      );
      statements.push(
        "UPDATE flow_main.instances SET settings=jsonb_set(settings,'{volumeId}',to_jsonb('" +
          id +
          "'::text)) WHERE id='" +
          item.instance +
          "'",
      );
      const f = path.join(dest, ".state", item.rel, "runtime-state.json");
      if (fs.existsSync(f)) {
        const saved = JSON.parse(fs.readFileSync(f));
        if (saved.stable) {
          saved.stable.volumeId = id;
          fs.writeFileSync(f, JSON.stringify(saved));
        }
      }
    } else {
      ensure(/^[a-f0-9]{48}$/.test(item.backup), "백업 ID 오류");
      statements.push(
        "UPDATE flow_main.catalog SET id='" +
          id +
          "',data=jsonb_set(data,'{id}',to_jsonb('" +
          id +
          "'::text)) WHERE id='" +
          item.backup +
          "'",
      );
    }
  }
  statements.push("SELECT count(*) FROM flow_main.instances");
  if(data.industrial)statements.push("SELECT count(*) FROM flow_industrial.models");
  pg(
    ["psql", "-U", "flow", "-X", "-1", "-v", "ON_ERROR_STOP=1", "-d", dbName],
    Buffer.from(statements.join(";\n") + ";"),
  );
  console.log("격리 복원 완료", dbName, dest);
}
if (action === "init") {
  fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyPath, randomBytes(32), {
    mode: 0o600,
    flag: "wx",
    flush: true,
  });
  console.log("키 생성", keyPath);
} else {
  ensure(
    !process.env.DATABASE_URL,
    "이 도구는 로컬 Compose PostgreSQL 전용입니다.",
  );
  if (action === "create" || streaming) await create();
  else if (["verify", "restore"].includes(action)) {
    const data = open(
      backupKey(keyPath),
      label,
      fs.readFileSync(file),
      256 * 1024 * 1024,
    );
    if (data.format === 2) {
      repo = blocks(file, backupKey(keyPath));
      repo.verify(data);
    }
    if (action === "restore") await restore(data);
    else
      console.log(
        "검증 완료",
        data.packageCount ?? "기록 없음",
        "개 패키지",
        data.schema,
        new Date(data.created).toISOString(),
        data.files.length,
        "개 파일",
        data.volumes.length,
        "개 볼륨",
      );
  } else
    throw Error(
      "init | create FILE | create-stream FILE | verify FILE | restore FILE NEW_DIR flow_recovery_NAME",
    );
}
