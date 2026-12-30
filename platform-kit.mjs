import {requirePrivate, stageDependencies} from "./kit-security.mjs";
// Single host releases. The .state path and the Compose project stay fixed across upgrades.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { industrialFiles, configureIndustrial, localBroker, runKit } from "./kit-industrial.mjs";
import { parseEnv } from "node:util";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { initializePKI } from "./identity.mjs";
const source = path.dirname(fileURLToPath(import.meta.url));
const [action, dir, arg] = process.argv.slice(2);
const check = (ok, message) => {
  if (!ok) throw Error(message);
};
check(
  dir &&
    [
      "export",
      "install",
      "upgrade",
      "rollback",
      "start",
      "stop-db",
      "source",
      "backup",
      "restore",
      "check",
    ].includes(action),
  "export|install|upgrade|rollback|start|source|stop-db|backup|restore|check HOME [HOST 또는 백업 파일]",
);
check(
  process.platform !== "win32" &&
    Number(process.versions.node.split(".")[0]) >= 24,
  "Node.js 24 이상과 macOS 또는 Linux가 필요합니다.",
);
process.umask(0o077);
const home = path.resolve(dir);
const root = path.join(home, "releases");
const file = path.join(home, "active.json");
const env = Object.fromEntries(
  [
    "PATH",
    "HOME",
    "TMPDIR",
    "DOCKER_HOST",
    "DOCKER_CONTEXT",
    "DOCKER_CONFIG",
    "XDG_RUNTIME_DIR",
    "FLOW_OPENSSL",
  ]
    .filter((k) => process.env[k])
    .map((k) => [k, process.env[k]]),
);
const run = (cwd, cmd, ...args) =>
  execFileSync(cmd, args, { cwd, env, stdio: "inherit" });
const node = (cwd, ...args) => run(cwd, process.execPath, ...args);
const compose = (...args) => run(home, "docker", "compose", "-f", path.join(home,"compose.yaml"), ...args);
const copy = (from, to) =>
  fs.cpSync(from, to, {
    recursive: true,
    verbatimSymlinks: true,
    mode: fs.constants.COPYFILE_FICLONE,
    errorOnExist: true,
    force: false,
  });
function release(id) {
  check(/^[a-f0-9-]{36}$/.test(id), "릴리스 ID 오류");
  return path.join(root, id);
}
function fingerprint(folder) {
  const hash = createHash("sha256");
  // Hash link destinations, without following them into mutable profiles.
  function walk(base) {
    for (const name of fs.readdirSync(path.join(folder, base)).sort()) {
      const item = path.join(base, name);
      const p = path.join(folder, item);
      const stat = fs.lstatSync(p);
      if (stat.isDirectory()) {
        walk(item);
        continue;
      }
      check(
        stat.isSymbolicLink() || stat.isFile(),
        "특수 파일이 포함돼 있습니다.",
      );
      const data = stat.isSymbolicLink()
        ? Buffer.from(fs.readlinkSync(p))
        : fs.readFileSync(p);
      hash.update(JSON.stringify([item, stat.mode, data.length])).update(data);
    }
  }
  walk("");
  return hash.digest("hex");
}
function verify(info) {
  const cwd = release(info.id);
  check(
    info.digest === fingerprint(cwd),
    "설치된 릴리스의 파일이 변경되었습니다.",
  );
  node(cwd, "--check", "server.mjs");
  run(cwd, "agent/target/debug/flow-agent", "--version");
  return cwd;
}
function stage(industrial) {
  const id = randomUUID(),
    folder = release(id);
  fs.mkdirSync(folder);
  try {
    stageDependencies(source, folder);
    const entries = fs
      .readdirSync(source)
      .filter((n) => n.endsWith(".mjs") && !n.endsWith(".test.mjs") && !["chrome-demo.mjs","tls-fixture.mjs","release-inventory.mjs"].includes(n));
    const agents = fs
      .readdirSync(path.join(source, "agent"))
      .filter((n) => /\.(mjs|cjs|html)$/.test(n) && !n.includes("test"))
      .map((n) => "agent/" + n);
    for (const name of [
      ...entries,
      ...(industrial?industrialFiles:[]),
      ...agents,
      "package.json",
      "package-lock.json",
      "schema.sql",
      "delivery/preflight.mjs",
      "compose.yaml",
      "public",
      "agent/installer",
      "agent/Cargo.lock",
      "agent/runtime",
      "agent/network",
    ]) {
      copy(path.join(source, name), path.join(folder, name));
    }
    for(const name of ["THIRD-PARTY.txt","release-inventory.json"])
      if(fs.existsSync(path.join(source,name))) copy(path.join(source,name),path.join(folder,name));
    fs.symlinkSync(
      path.join(home, ".state/profiles"),
      path.join(folder, "agent/profiles"),
      "dir",
    );
    copy(
      path.join(source, "agent/target/release/flow-agent"),
      path.join(folder, "agent/target/debug/flow-agent"),
    );
    check(
      fs.statSync(path.join(folder, "public/bundle.js")).size > 0,
      "관리 화면 빌드가 필요합니다.",
    );
    check(
      fs.existsSync(
        path.join(folder, "agent/runtime/node_modules/node-red/package.json"),
      ),
      "공식 Node-RED 패키지를 준비하세요.",
    );
    node(folder, "agent/runtime/install.mjs");
    const info = { id, digest: fingerprint(folder), created: Date.now() };
    verify(info);
    return info;
  } catch (e) {
    fs.rmSync(folder, { recursive: true, force: true });
    throw e;
  }
}
function activate(current, previous, backup) {
  const tmp = file + "." + randomUUID();
  fs.writeFileSync(
    tmp,
    JSON.stringify({ current, previous, backup }, null, 2),
    { flag: "wx", flush: true },
  );
  fs.renameSync(tmp, file);
  console.log("활성 릴리스", current.id);
}
if (action === "export") {
  check(!home.startsWith(source + path.sep) && home!==source, "소스 외부 경로가 필요합니다.");
  fs.mkdirSync(home);
  fs.mkdirSync(root);
  const folder=release(stage(process.env.FLOW_KIT_INDUSTRIAL==="1").id);
  fs.unlinkSync(path.join(folder,"agent/profiles"));
  copy(path.join(source,"agent/profiles/random"),path.join(folder,"agent/profiles/random"));
  fs.renameSync(path.join(folder,"agent/target/debug"),path.join(folder,"agent/target/release"));
  fs.renameSync(folder,path.join(home,"kit"));
  fs.rmdirSync(root);
} else if (action === "install") {
  check(
    !home.startsWith(source + path.sep) && home !== source,
    "소스 외부의 새 경로를 사용하세요.",
  );
  const industrial=process.env.FLOW_KIT_INDUSTRIAL==="1";
  if(industrial) check(industrialFiles.every(f=>fs.existsSync(path.join(source,f))),"npm run kit:build:industrial 실행이 필요합니다.");
  fs.mkdirSync(home);
  fs.mkdirSync(root);
  for (const folder of [".state", ".secrets", "backups"])
    fs.mkdirSync(path.join(home, folder));
  copy(
    path.join(source, "agent/profiles/random"),
    path.join(home, ".state/profiles/random"),
  );
  initializePKI(path.join(home, ".state/device-pki"), arg || "127.0.0.1");
  for (const name of ["archive", "environment"])
    fs.writeFileSync(
      path.join(home, ".secrets", name + ".key"),
      randomBytes(32),
      { flag: "wx", flush: true },
    );
  fs.writeFileSync(
    path.join(home, ".env"),
    (industrial?"FLOW_KIT_INDUSTRIAL=1\n":"")+"POSTGRES_PASSWORD=" +
      randomBytes(32).toString("hex") +
      "\nCOMPOSE_PROJECT_NAME=fp_" +
      randomBytes(8).toString("hex") +
      "\nPORT=3100\nMQTT_BIND=127.0.0.1\nMQTT_TLS_PORT=8883\nEDITOR_TLS_PORT=9443\n",
    { flag: "wx", flush: true },
  );
  copy(path.join(source, "compose.yaml"), path.join(home, "compose.yaml"));
  activate(stage(industrial));
  console.log("설치 완료 · 시작 전 .env 및 키 보관 위치를 확인하세요.");
} else {
  requirePrivate(home,true);
  requirePrivate(file);
  requirePrivate(path.join(home,".env"));
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  Object.assign(
    env,
    parseEnv(fs.readFileSync(path.join(home, ".env"), "utf8")),
    {
      STATE: path.join(home, ".state"),
      FLOW_PKI_DIR: path.join(home, ".state/device-pki"),
      FLOW_BACKUP_KEY_FILE: path.join(home, ".secrets/archive.key"),
      FLOW_ENV_KEY_FILE: path.join(home, ".secrets/environment.key"),
      COMPOSE_FILE: path.join(home, "compose.yaml"),
    },
  );
  check(
    !env.DATABASE_URL && /^fp_[a-f0-9]{16}$/.test(env.COMPOSE_PROJECT_NAME),
    "설치 전용 Compose 설정이 필요합니다.",
  );
  const composeFile = path.join(home,"compose.yaml");
  const reference = path.join(release(state.current.id),"compose.yaml");
  check(fs.lstatSync(composeFile).isFile() && fs.readFileSync(composeFile).equals(fs.readFileSync(reference)),
    "설치된 Compose 구성이 변경되었습니다.");
  if (action !== "stop-db") {
    requirePrivate(path.join(home,".secrets"),true);
    for (const key of [env.FLOW_BACKUP_KEY_FILE,env.FLOW_ENV_KEY_FILE]) requirePrivate(key);
  } else verify(state.current);
  const industrial=env.FLOW_KIT_INDUSTRIAL==="1";
  const local=industrial&&configureIndustrial(home,env);
  if(industrial && action !== "stop-db"){
    const keys = env.FLOW_LOCAL_BROKER_DIR;
    if(fs.existsSync(keys)){
      requirePrivate(keys,true);
      for(const name of fs.readdirSync(keys))
        if(name.endsWith(".key")) requirePrivate(path.join(keys,name));
    }
    if(!local){
      check(path.isAbsolute(env.FLOW_DATA_MQTT_PASSWORD_FILE),"외부 MQTT 키는 절대 경로가 필요합니다.");
      requirePrivate(env.FLOW_DATA_MQTT_PASSWORD_FILE);
    }
  }
  if(action==="source"){
    check(local && arg,"로컬 산업 브로커와 소스 UUID가 필요합니다.");
    localBroker(verify(state.current),env,"source",arg);
    process.exit(0);
  }
  const lock = path.join(home, ".operation");
  fs.mkdirSync(lock);
  try {
    if (action === "stop-db") compose("stop", "db");
    else {
      const cwd = verify(state.current);
      check(
        fs.realpathSync(path.join(cwd, "agent/profiles")) ===
          fs.realpathSync(path.join(home, ".state/profiles")),
        "패키지 저장소 경로를 확인하세요.",
      );
      for (const key of [env.FLOW_BACKUP_KEY_FILE, env.FLOW_ENV_KEY_FILE])
        check(fs.statSync(key).size === 32, "키 파일 오류");
      if (action === "check") {
        compose("config", "--quiet");
        if(industrial){
          check(industrialFiles.every(f=>fs.existsSync(path.join(cwd,f))),"산업 엔진 배포 파일을 확인하세요.");
          run(cwd,"java","-version");
        }
      }
      else {
        compose("up", "-d", "--wait", "db");
        if (action === "start") {
          await runKit(cwd,env,industrial,local);
        } else if (action === "restore") {
          check(arg, "복원할 백업 파일을 입력하세요.");
          const id = randomBytes(8).toString("hex"),
            backup = path.resolve(arg);
          node(cwd, "disaster.mjs", "verify", backup);
          node(
            cwd,
            "disaster.mjs",
            "restore",
            backup,
            path.join(home, "recovered-" + id),
            "flow_recovery_" + id,
          );
        } else {
          if (action === "rollback")
            check(state.previous, "이전 릴리스가 없습니다.");
          const backup = path.join(home, "backups", randomUUID() + ".flowdr");
          node(cwd, "disaster.mjs", "create-stream", backup);
          node(cwd, "disaster.mjs", "verify", backup);
          console.log("백업 경로", backup);
          if (action !== "backup") {
            const next = action === "upgrade" ? stage(industrial) : state.previous;
            if (action === "rollback") verify(next);
            check(fs.readFileSync(composeFile).equals(fs.readFileSync(path.join(release(next.id),"compose.yaml"))),"Compose 변경은 별도 마이그레이션이 필요합니다.");
            activate(next, state.current, backup);
          }
        }
      }
    }
  } finally {
    fs.rmdirSync(lock);
  }
}
