import {errorCode} from "./error-codes.mjs";
import { industrialModel, dataStatus, pathDevices, edgeProfile } from "./data-status.mjs";
import { fleetAdmin } from "./fleet-admin.mjs";
import { streamChanges } from "./overview-events.mjs";
import * as updates from "./updates.mjs";
import {submit,hookJobs,recordHook} from "./control-api.mjs";
import {traffic} from "./traffic.mjs";
import {configCommand} from "./managed-config.mjs";
import {apiKey,external,keyCommand,status} from "./platform-ops.mjs";
import {configureTeam} from "./governance.mjs";
import { runtimeLogs } from "./runtime-logs.mjs";
import * as software from "./software.mjs";
import * as releases from "./runtime-releases.mjs";
import { sidebar } from "./editor-sidebar.mjs";
import { verifiedBytes } from "./agent/installer/signature.mjs";
import { installers, installerTrust } from "./agent/installer/catalog.mjs";
import { accounts, accessInfo, limitAccess } from "./accounts.mjs";
import { managePackages } from "./package-admin.mjs";
import { packProfile, profileId } from "./agent/offline.mjs";
import { hosts, indexHosts } from "./instance-hosts.mjs";
import * as commands from "./command-queue.mjs";
import * as vault from "./vault.mjs";
import { configure, permits, rollover,maintainPKI } from "./identity.mjs";
import { claim, provision } from "./provision.mjs";
import { effectiveChannels,notifications,policies, pending, deliver, record, report } from "./dispatch.mjs";
import { lifecycle, profiles } from "./lifecycle.mjs";
import { recordEditorDeploy } from "./editor-history.mjs";
import { operation, advance, log } from "./operations.mjs";
import { stepMigration, stateDir } from "./migration.mjs";
import { gzip } from "node:zlib";
import { monitor } from "./monitor.mjs";
import { waveCommand, activeWave, advanceWave } from "./waves.mjs";
import { reconcile, verdict } from "./rollout.mjs";
import { memberCommand } from "./auth.mjs";
import { token } from "./fleet.mjs";
import { copyState, schedule, cancel, runJob } from "./jobs.mjs";
import { telemetry } from "./telemetry.mjs";
import { gateway } from "./gateway.mjs";
import { startBroker } from "./mqtt.mjs";
import {
  identify,
  checkOtp,
  restoreSessions,
  persistSession,
  login,
  logout,
  issueTicket,
  exchange,
  revokeAdmins,
} from "./auth.mjs";
import http from "node:http";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { initialize } from "./storage.mjs";
import { execute, hash, preflight } from "./fleet.mjs";
configure();
if (process.env.FLOW_STANDBY === "1" && process.send)
  process.once("disconnect", () => process.exit(1));
const channels = policies();
const store = await initialize();
maintainPKI();
const cluster =
  process.env.FLOW_CLUSTER === "1"
    ? (await import("./cluster.mjs")).distributed(store.sql)
    : null;
if (cluster) await restoreSessions(store.sql);
const metrics = await telemetry(store.sql);
let cursor = 0;
const changed = new Map(),
  metadata = new Map();
function mark(id) {
  metadata.set(id, ++cursor);
  changed.set(id, cursor);
}
function reindex() {
  store.byId = new Map(store.db.devices.map((d) => [d.id, d]));
  store.byKey = new Map(store.db.devices.map((d) => [d.key, d]));
  indexHosts(store);
}
reindex();
const alerts = await monitor(store.sql, mark);
let revision = token();
const monitorReports = new Map(),
  reports = new Map(),
  children = new Map();
const router=traffic(process.env.FLOW_TRAFFIC,()=>store.db,reports);
const port = Number(process.env.PORT || 3100);
const installerPublicKey = installerTrust();
const host = "127.0.0.1:" + port;
const journal = runtimeLogs(store, serialize, host);
const assets = {
  "/": ["index.html", "text/html"],
  "/theme-init.js": ["theme-init.js", "text/javascript"],
  "/bundle.js": ["bundle.js", "text/javascript"],
  "/bundle.css": ["bundle.css", "text/css"],
  "/font.css": ["font.css", "text/css"],
};
const retryTimers = new Map();
let closing = false;
const binary = "agent/target/debug/flow-agent";
function launch() {
  if (closing) return;
  for (const d of store.db.devices.filter(
    (x) =>
      x.hostKey &&
      !["copying", "reverting"].includes(x.migration?.phase) &&
      !children.has(x.id) &&
      !retryTimers.has(x.id),
  )) {
    const p = spawn(binary, [], {
      env: {
        DEVICE_TOKEN: d.hostKey,
        ...(process.env.FLOW_APP_POLICY
          ? {
              FLOW_APP_POLICY: process.env.FLOW_APP_POLICY,
              HOME: process.env.HOME,
            }
          : {}),
        RUNTIME_DRIVER: d.driver || "process",
        FLOW_DENY_BRIDGE: process.env.FLOW_DENY_BRIDGE,
        FLOW_RUNTIME_POLICY_FILE: process.env.FLOW_RUNTIME_POLICY_FILE ||
          (d.driver==="docker" ? process.env.FLOW_DOCKER_POLICY_FILE : undefined),
        ...(d.driver === "docker"
          ? {
              RUNTIME_SIZE: d.size,
              HOME: process.env.HOME,
              DOCKER_CONFIG: process.env.DOCKER_CONFIG,
              DOCKER_HOST: process.env.DOCKER_HOST,
              DOCKER_CONTEXT: process.env.DOCKER_CONTEXT,
              XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
            }
          : {}),
        STATE: stateDir(d),
        PORT: String(port),
        RED_PORT: String(d.port),
        PATH: process.env.PATH,
      },
      stdio: "inherit",
    });
    children.set(d.id, p);
    p.on("error", (e) => console.error(e.message));
    p.once("close", () => {
      children.delete(d.id);
      if (!closing)
        retryTimers.set(
          d.id,
          setTimeout(() => {
            retryTimers.delete(d.id);
            launch();
          }, 5000),
        );
    });
  }
}
const rolling = new Set();
function unsEligible(d){
  return d.identity && !d.identity.revoked && !d.pendingApproval && !d.disabled && !d.monitorOnly;
}
async function runtimeProfile(team,link){
  const {model,paths}=await industrialModel({team,action:"unsProfile",external:false,actor:"edge-profile"});
  const dir=process.env.FLOW_UNS_KEY_DIR||process.env.FLOW_LOCAL_BROKER_DIR;
  if(!dir||!link||link.team!==team||!model.sources.some(s=>s.id===link.source&&s.enabled)||
      !/^[0-9a-f-]{36}$/.test(link.source))throw Error("UNS source disabled");
  const file=dir+"/"+link.source+".key";
  const stat=fs.lstatSync(file);
  if(!stat.isFile() || stat.size>65536 || (process.platform!=="win32" && (stat.mode&0o077)))throw Error("UNS key permissions");
  const config={...link,url:process.env.FLOW_UNS_MQTT_URL,password:fs.readFileSync(file,"utf8").trim(),
    ca:process.env.FLOW_UNS_CA_FILE?fs.readFileSync(process.env.FLOW_UNS_CA_FILE,"utf8"):undefined};
  const data=JSON.stringify(edgeProfile(config,team,model,paths));
  if(Buffer.byteLength(data)>1048576)throw Error("UNS profile size");
  return data;
}
function sync(d, r, transport, peer) {
  if (!r || typeof r.status !== "string") return;
  if (d.monitorOnly) {
    if (r.monitorOnly !== true || r.instanceId !== d.id || r.port !== d.port)
      return;
    const text = (v) => (typeof v === "string" ? v.slice(0, 100) : "");
    monitorReports.set(d.id, {
      transport,
      seen: Date.now(),
      status: r.status === "TCP 응답" ? "TCP 응답" : "TCP 미응답",
      redVersion: text(r.redVersion),
      agent: text(r.agent),
      hostName: text(r.hostName),
    });
    return { monitorOnly: true };
  }
  if (
    r.monitorOnly ||
    (d.instanceHost && (r.instanceId !== d.id || r.port !== d.instancePort))
  )
    return;
  const info = {
    transport,
    archiveCapable: r.archiveCapable === true,
    failure: typeof r.failure === "string" ? r.failure.slice(0, 500) : "",
    seen: Date.now(),
    status: r.status.slice(0, 100),
    current: Number(r.current),
    applied: Number(r.generation),
    disk:
      Number.isFinite(r.disk) && r.disk >= 0 && r.disk <= 100 ? r.disk : null,
    runtimePid: null,
    volumeApplied: null,
    activeProfile: null,
  };
  for (const k of [
    "extendedRecovery",
    "logWriteError",
    "stateError",
    "recovered",
    "cpuHigh",
    "ramHigh",
    "diskLow",
  ])
    if (typeof r[k] === "boolean") info[k] = r[k];
  for (const k of [
    "syncMs","syncFailures","processSeconds",
    "oldestLogSeconds",
    "logPending",
    "logDropped",
    "availableBytes",
    "processBytes",
    "processCpu",
    "watchdogMisses",
    "healthySeconds",
    "retryInSeconds",
    "lastOfflineSeconds",
    "cpuThreads",
    "runtimePid",
    "restartLimitApplied",
    "retriesUsed",
    "cpu",
    "memory",
    "total",
    "port",
    "agentUptime",
    "restarts",
    "reconnects",
  ])
    if (Number.isFinite(r[k])) info[k] = r[k];
  for (const k of [
    "redVersion",
    "hostName",
    "cpuModel",
    "activeProfile",
    "volumeApplied",
    "os",
    "arch",
    "agent",
    "runtimeDriver",
    "runtimeSize",
    "runtimeImage",
    "runtimeNetwork",
    "targetPlatform",
    "targetArch",
  ])
    if (typeof r[k] === "string") info[k] = r[k].slice(0, 100);
  info.guardCapable = r.guardCapable === true;
  info.agentEvents = Array.isArray(r.agentEvents)
    ? r.agentEvents
        .slice(-32)
        .filter(
          (x) =>
            Number.isSafeInteger(x?.time) &&
            Number.isSafeInteger(x.version) &&
            typeof x.kind === "string",
        )
        .map(({ time, kind, version }) => ({
          time,
          kind: kind.slice(0, 30),
          version,
        }))
    : [];
  info.packageDownload = r.packageDownload === true;
  info.availableProfiles = Array.isArray(r.availableProfiles)
    ? r.availableProfiles
        .filter((n) => typeof n === "string" && /^[a-zA-Z0-9_-]{1,48}$/.test(n))
        .slice(0, 128)
    : null;
  info.packageInventory = Array.isArray(r.packageInventory)
    ? r.packageInventory.slice(0, 200).map((p) => ({
        name: String(p?.name || "").slice(0, 128),
        version: String(p?.version || "").slice(0, 48),
        license: String(p?.license || "").slice(0, 80),
      }))
    : null;
  info.logs = Array.isArray(r.logs)
    ? r.logs.slice(-60).map((x) => String(x).slice(0, 400))
    : [];
  if (d.editorHash && Array.isArray(r.live)) info.live = r.live;
  const last = d.versions.at(-1);
  const healthPath = last?.healthPath || "";
  info.healthCapable = r.healthCapable === true;
  info.healthPassed =
    typeof r.healthPassed === "string" ? r.healthPassed.slice(0, 160) : "";
  info.incompatible = !!healthPath && !info.healthCapable && d.running;
  if (info.incompatible)
    info.failure = "HTTP 상태 확인은 Agent 0.5 이상이 필요합니다.";
  info.probeCapable = r.probeCapable === true;
  info.probePath =
    typeof r.probePath === "string" ? r.probePath.slice(0, 160) : "";
  info.probeCode = Number.isInteger(r.probeCode) ? r.probeCode : 0;
  info.probeMs = Number.isFinite(r.probeMs) ? r.probeMs : null;
  info.runtimeStats = null;
  if (
    r.runtimeDriver === "docker" &&
    ["cpu", "ram", "pids"].every((k) => Number.isFinite(r.runtimeStats?.[k]))
  ) {
    const { cpu, ram, pids } = r.runtimeStats;
    info.runtimeStats = {
      cpu,
      ram,
      pids,
      container:
        typeof r.runtimeStats.container === "string"
          ? r.runtimeStats.container.slice(0, 12)
          : null,
    };
  }
  info.releaseCapable = r.releaseCapable === true;
  info.activeRelease =
    typeof r.activeRelease === "string" ? r.activeRelease.slice(0, 64) : null;
  info.managerCapable = r.managerCapable === true;
  if (d.pendingApproval) {
    reports.set(d.id, {
      transport,
      seen: info.seen,
      os: info.os,
      arch: info.arch,
      agent: info.agent,
      hostName: info.hostName,
      cpuModel: info.cpuModel,
      cpuThreads: info.cpuThreads,
      total: info.total,
      status: "등록 승인 대기",
      applied: 0,
      current: 0,
    });
    changed.set(d.id, ++cursor);
    return {deviceName:d.name, awaitingApproval: true, generation: 0, running: false };
  }
  info.equipment = Array.isArray(r.equipment)
    ? r.equipment
        .slice(0, 8)
        .filter(
          (x) =>
            ["config", "PLC", "Modbus TCP", "OPC UA", "MQTT"].includes(
              x?.kind,
            ) &&
            [
              "invalid",
              "tcp",
              "ack",
              "connack",
              "unavailable",
              "refused",
            ].includes(x.state),
        )
        .map((x) => ({
          name: typeof x.name === "string" ? x.name.slice(0, 96) : "",
          kind: x.kind,
          state: x.state,
          ms: Number.isSafeInteger(x.ms) ? x.ms : 0,
        }))
    : [];
  if (
    peer &&
    r.autoRenew === true &&
    !rolling.has(d.id) &&
    (d.identity.pending?.identity.fingerprint === peer.fingerprint256 ||
      (!d.identity.pending && (d.identity.requested || d.identity.expires - Date.now() <= 14 * 86400000)))
  ) {
    rolling.add(d.id);
    serialize(async () => {
      const next = copyState(store.db);
      const target = next.devices.find((x) => x.id === d.id);
      const event = target && rollover(target, peer);
      if (event) {
        next.audit.unshift({
          team: d.team,
          app: d.app,
          name: d.name,
          time: Date.now(),
          actor: "Agent",
          event,
        });
        await commit(next);
      }
    })
      .catch(() => console.error("인증서 자동 갱신 실패", d.id))
      .finally(() => rolling.delete(d.id));
  }
  info.autoRenew = !!d.identity && r.autoRenew === true;
  info.policyCapable = r.policyCapable === true;
  info.managedUpdates = r.managedUpdates === true;
  const job = d.upgrade;
  const progress = r.agentUpdate;
  info.updateState = null;
  if (
    job &&
    progress?.id === job.id &&
    progress.version === job.version &&
    [
      "downloading",
      "checking",
      "waiting",
      "success",
      "rejected",
      "rollback",
    ].includes(progress.state)
  ) {
    info.updateState = progress.state;
    if (
      !job.result &&
      ["success", "rollback", "rejected"].includes(progress.state) &&
      (progress.state !== "success" || info.agent === job.version)
    ) {
      serialize(async () => {
        const next = copyState(store.db);
        const device = next.devices.find((t) => t.id === d.id);
        if (device?.upgrade?.id !== job.id || device.upgrade.result) return;
        device.upgrade = {
          ...job,
          result: progress.state,
          finished: Date.now(),
        };
        next.audit.unshift({
          team: d.team,
          app: d.app,
          name: d.name,
          time: Date.now(),
          actor: "Agent",
          event: "Agent " + job.version + " · " + progress.state,
        });
        await commit(next);
      }).catch((e) => console.error("Agent 업데이트 기록 오류", e.message));
    }
  }
  info.configCapable=typeof r.configDigest==="string" && /^(?:[a-f0-9]{64}|error)?$/.test(r.configDigest)
  if(info.configCapable){info.configDigest=r.configDigest;info.configError=r.configError===true}
  const logAck = journal.ingest(d, r);
  reports.set(d.id, info);
  changed.set(d.id, ++cursor);
  if (d.runtimeChange?.pending && info.applied === d.generation) {
    serialize(async () => {
      const next = copyState(store.db);
      if (
        releases.finishRuntime(
          next,
          next.devices.find((x) => x.id === d.id),
          info,
        )
      )
        await commit(next);
    }).catch((e) => console.error("런타임 전환 기록 실패", e.message));
  }
  if (verdict(d, info, d.versions.length)) {
    serialize(async () => {
      const current = store.db.devices.find((x) => x.id === d.id);
      if (
        current &&
        verdict(current, reports.get(d.id), current.versions.length)
      )
        await commit(copyState(store.db));
    }).catch((e) => console.error("배포 결과 기록 실패", e.message));
  }
  metrics.report(d.id, info);
  if (info.incompatible) return undefined;
  const config=info.configCapable&&!d.pendingApproval&&!d.disabled&&store.db.catalog.find(x=>x.kind==="managed-config"&&x.device===d.id);
  return {
    configPayload:config && info.configDigest!==config.digest?config.configPayload:undefined,
    deviceName:d.name,
    unsManaged:!!(unsEligible(d)&&d.unsLink?.team===d.team),
    logAck,
    runtimeRelease: d.runtimeRelease || undefined,
    runtimeJob: d.runtimeChange?.id,
    renewedCertificate:
      peer &&
      r.autoRenew === true &&
      d.identity.fingerprint === peer.fingerprint256 &&
      !d.transfer &&
      !d.editorHash
        ? d.identity.pending?.cert
        : undefined,
    transfer:
      d.transfer && d.transfer.expires > Date.now()
        ? { id: d.transfer.id, mode: d.transfer.mode }
        : undefined,
    agentUpdate:
      info.managedUpdates &&
      job &&
      !job.result &&
      job.expires > Date.now() &&
      !d.editorHash
        ? {
            id: job.id,
            version: job.version,
            expires: job.expires,
            sha256: job.sha256,
          }
        : undefined,
    runtimeSize: d.size,
    volumeId: d.volumeId,
    watchdog: !!d.watchdog,watchdog5xx:!!d.watchdog5xx,
    reserveMiB: d.reserveMiB || 0,
    restartLimit: d.restartLimit ?? 3,
    network: d.network,
    runtimeImage: d.digest || undefined,
    probePath: alerts.rule(d.id).path === healthPath ? healthPath : "",
    healthPath,
    generation: d.generation,
    running: d.running,
    env: d.env,
    editorHash: d.editorHash,
    profile: d.versions.at(-1)?.profile || "",
    version: d.versions.length,
    flows:
      r.current === d.versions.length ? undefined : d.versions.at(-1)?.flows,
  };
}
store.runtimeData = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const auth = req.headers.authorization?.replace(/^Bearer /, "") || "";
    const d = store.byKey.get(hash(auth));
    if (
      (!d?.transfer &&
        req.url !== "/runtime-package" &&
        req.url !== "/runtime-release" &&
        req.url !== "/runtime-bootstrap" &&
        req.url !== "/runtime-uns" &&
        req.url !== "/software-sync") ||
      !d ||
      d.disabled ||
      d.pendingApproval ||
      !permits(d, req.socket) ||
      (!d.identity &&
        !d.hostKey &&
        !(req.url === "/runtime-package" && req.socket.encrypted)) ||
      req.method !== "POST"
    ) {
      if (req.url === "/software-sync") {
        res.writeHead(403);
        return res.end();
      }
      throw Error();
    }
    if (req.url === "/runtime-uns") {
      if(!unsEligible(d) || !req.socket.encrypted || !d.running ||
          req.socket.getPeerCertificate()?.fingerprint256!==d.identity.fingerprint)throw Error();
      const data=await runtimeProfile(d.team,d.unsLink);
      res.setHeader("Content-Type","application/json");
      res.end(data);
      return;
    }
    if (req.url === "/runtime-bootstrap") {
      if (!req.socket.encrypted || !d.identity || !d.running) throw Error();
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 256) throw Error();
      }
      const sha = JSON.parse(body).sha256;
      if (typeof sha !== "string" || !/^[0-9a-f]{64}$/.test(sha)) throw Error();
      const file = (process.env.FLOW_INSTALLER_DIR || "agent/target") + "/" + sha + ".fpruntime";
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size > 268435456) throw Error();
      res.writeHead(200, {"Content-Type":"application/octet-stream","Content-Length":st.size});
      fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
      return;
    }
    if (req.url === "/runtime-release") return releases.streamRelease(d, res);
    if (req.url === "/runtime-package") {
      const name = d.versions.at(-1)?.profile;
      if (!profileId.test(name) || !d.running) throw Error();
      res.setHeader("Content-Type", "application/json");
      return res.end(
        JSON.stringify(packProfile("agent/profiles/" + name, name)),
      );
    }
    let size = 0;
    const chunks = [];
    for await (const b of req) {
      if (
        (size += b.length) >
        (req.url === "/software-sync" ? 0.25 : 36) * 1024 * 1024
      )
        throw Error();
      chunks.push(b);
    }
    const p = JSON.parse(Buffer.concat(chunks));
    const result = await serialize(async () => {
      const next = copyState(store.db);
      if (req.url === "/software-sync") {
        const current = next.devices.find((x) => x.key === hash(auth));
        if (
          !current ||
          current.disabled ||
          current.pendingApproval ||
          !permits(current, req.socket)
        )
          throw Error();
        const response = software.sync(next, current, p);
        if (!p.job) await journal.apps(current, p.entries);
        if (response.changed) await commit(next);
        return response.result;
      }
      const change = await vault.receive(store.sql, next, auth, req.socket, p);
      if (change.entries) return change;
      await commit(next, null, change);
      return { ok: true };
    });
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(result));
  } catch {
    res.writeHead(409);
    res.end();
  }
};
const editorSaveErrors = new Map();
store.enroll = (auth, input, socket) =>
  serialize(async () => {
    const next = copyState(store.db);
    const result = claim(next, auth, input, socket);
    await commit(next);
    return result;
  });
const editor = gateway(
  store,
  port,
  ({ id, auth, editorHash, key }, body) => {
    serialize(async () => {
      const user = identify(store.db, auth);
      const device = store.db.devices.find((d) => d.id === id);
      if (
        !user ||
        !device ||
        device.key !== key ||
        device.editorHash !== editorHash
      )
        return;
      const next = copyState(store.db);
      recordEditorDeploy(next, user, id, body, reports);
      await commit(next);
      editorSaveErrors.delete(id);
    }).catch(() => {
      editorSaveErrors.set(id, Date.now());
      mark(id);
      console.error("Node-RED 편집본 자동 저장 실패", id);
    });
  },
  (s, input, valid) =>
    serialize(async () => {
      if (!valid())
        throw Object.assign(Error("편집 세션이 종료되었습니다."), {
          code: 403,
        });
      const write = ["save", "restore"].includes(input.action);
      const db = write ? copyState(store.db) : store.db;
      const result = sidebar(
        db,
        identify(store.db, s.auth),
        s.id,
        input,
        reports,
        port,
      );
      if (write) await commit(db);
      return result;
    }),
);
const closeBroker =
  process.env.FLOW_BROKER_PAIR === "1"
    ? await (await import("./broker-cluster.mjs")).pair(store, port + 100, sync)
    : await startBroker(store, port + 100, sync);
let queue = Promise.resolve();
function serialize(task) {
  const pending = queue.then(task);
  queue = pending.catch(() => {});
  return pending;
}
async function commit(next, transfer, archive, receipt) {
  for (const d of next.devices) {
    const prior = store.byId.get(d.id);
    if (prior?.runtimeChange?.pending && d.generation !== prior.generation) {
      if (!d.disabled)
        throw Object.assign(Error("Node-RED 전환이 끝날 때까지 기다리세요."), {
          code: 409,
        });
      d.runtimeChange = {
        ...prior.runtimeChange,
        pending: false,
        outcome: "failed",
        error: "장치 비활성화",
      };
    }
    if (prior && d.versions.length > prior.versions.length) {
      if (prior.deployLocked)
        throw Object.assign(Error("배포 잠금 상태입니다."), { code: 409 });
      if (prior.autoBackup && prior.versions.length) {
        const version =
          reports.get(d.id)?.current ||
          prior.versions.findLastIndex((v) => v.outcome === "success") + 1;
        const v = prior.versions[version - 1];
        if (!v)
          throw Object.assign(
            Error(
              "활성 버전을 확인한 후 배포하세요. 자동 백업에 원본이 필요합니다.",
            ),
            { code: 409 },
          );
        const id = token();
        next.catalog.unshift({
          id,
          kind: "backup",
          name: prior.name + " · 배포 전",
          team: prior.team,
          sourceId: d.id,
          created: Date.now(),
          actor: d.versions.at(-1).actor,
          version,
          flows: v.flows,
          profile: v.profile,
          healthPath: v.healthPath,
          env: { ...prior.env },
          size: prior.size,
          restartLimit: prior.restartLimit ?? 3,
          reserveMiB: prior.reserveMiB,
          watchdog: prior.watchdog,
          stack: prior.stack,
          digest: prior.digest,
          volume: false,
          automatic: true,
        });
        d.versions.at(-1).backupId = id;
        log(next, d, "배포 전 구성 백업 v" + version);
      }
    }
    if (d.transfer?.origin) {
      const source = next.devices.find(x=>x.id===d.transfer.origin);
      if (!source || source.running || source.team!==d.team || source.app!==d.app || d.deployLocked)
        throw Object.assign(Error("신규 장치 복원이 끝날 때까지 장치 상태를 유지하세요."),{code:409});
    }
    if (d.transfer && d.transfer.generation !== d.generation) {
      if (!d.disabled)
        throw Object.assign(Error("데이터 백업 또는 복원 중입니다."), {
          code: 409,
        });
      delete d.transfer;
    }
  }
  reconcile(next, reports);
  const now = Date.now();
  for (const d of next.devices)
    commands.observe(next, d, reports.get(d.id), now);
  await store.persist(store.db, next, async () => {
    if (transfer) await alerts.saveRule(transfer.id, transfer.settings);
    if (archive) await vault.persistArchive(store.sql, archive);
    if (receipt) await receipt();
  });
  if (transfer) {
    alerts.acceptRule(transfer.id, transfer.settings);
    mark(transfer.id);
  }
  store.db = next;
  reindex();
  revision = token();
  launch();
}
let working = false;
const worker = setInterval(async () => {
  if (working) return;
  working = true;
  try {
    await serialize(async () => {
      const now = Date.now();
      if (
        store.db.devices.some((d) =>
          commands.needsWork(d, reports.get(d.id), now),
        )
      ) {
        const next = copyState(store.db);
        if (cluster) {
          const guard = await cluster.advance(next, reports, now);
          if (guard) await commit(next, null, null, guard);
        } else {
          commands.advanceQueue(next, reports, now);
          await commit(next);
        }
      }
      if (vault.due(store.db, Date.now())) {
        const next = copyState(store.db);
        vault.tick(next, reports, Date.now());
        await commit(next);
      }
      const active = store.db.devices.find((d) => d.migration?.active);
      if (active) {
        const next = copyState(store.db),
          d = next.devices.find((x) => x.id === active.id);
        d.migration = structuredClone(d.migration);
        if (await stepMigration(d, reports.get(d.id), children)) {
          log(next, d, "Docker 이관 · " + d.migration.phase);
          if (["copying", "reverting"].includes(d.migration.phase))
            reports.delete(d.id);
          await commit(next);
        }
      }
      if (
        store.db.campaigns.some(
          (c) =>
            ["scheduled", "running"].includes(c.status) &&
            c.start <= Date.now(),
        )
      ) {
        const next = copyState(store.db);
        if (advance(next, reports)) await commit(next);
      }
      if (store.db.waves?.some(activeWave)) {
        const next = copyState(store.db);
        let changed = false;
        for (const w of next.waves.filter(activeWave))
          if (advanceWave(next, w, reports)) changed = true;
        if (changed) await commit(next);
      }
      const job = store.db.jobs
        .filter((x) => x.status === "pending" && x.due <= Date.now())
        .sort((a, b) => a.due - b.due)[0];
      if (!job) return;
      const next = copyState(store.db);
      if (runJob(next, job.id, reports)) await commit(next);
    });
  } catch (e) {
    console.error("예약 처리 실패", e.message);
  } finally {
    working = false;
  }
}, 500);
let scanning = false;
const scan = setInterval(async () => {
  if (scanning) return;
  scanning = true;
  try {
    await serialize(async () => {
      const now = Date.now();
      await alerts.connectDevices([...reports.keys()]);
      for (const d of store.db.devices)
        await alerts.evaluate(d, reports.get(d.id), now);
    });
  } catch (e) {
    console.error("모니터링 실패", e.message);
  } finally {
    scanning = false;
  }
}, 1000);
let sending;
const dispatch = channels.length
  ? setInterval(() => {
      if (sending || closing) return;
      sending = serialize(async() => {
 const list=effectiveChannels(channels,store.db)
 return [...await pending(store.sql,list),...await hookJobs(store.sql,list)]
 })
        .then((jobs) =>
          Promise.all(
            jobs.map(async (job) => {
              let ok = false;
              try {
                await deliver(job.c, job.event);
                ok = true;
              } catch {
                console.error(
                  "외부 알림 발송 실패",
                  job.c.id,
                  job.event.incident||job.event.batch,
                );
              }
              await serialize(() => job.hook?recordHook(store.sql,job,ok):record(store.sql, job, ok));
            }),
          ),
        )
        .catch(() => console.error("외부 알림 처리 오류"))
        .finally(() => {
          sending = null;
        });
    }, 3000)
  : null;
const flush = setInterval(
  () =>
    serialize(async () => {
      await metrics.flush();
      await journal.prune();
      await software.cleanRepository(store.sql,store.db);
      if (cluster)
        await store.sql.query("DELETE FROM shared_sessions WHERE expires<=$1", [
          Date.now(),
        ]);
      await store.sql.query("DELETE FROM command_hooks WHERE due<$1",[Date.now()-7*86400000])
      await store.sql.query("DELETE FROM command_receipts WHERE expires<$1", [
        Date.now(),
      ]);
    }).catch((e) => console.error(e.message)),
  10000,
);
function overview(user, input) {
  const db = store.db;
  const access = user.id || "admin";
  const key = revision + ":" + access;
  const visible = (d) =>
    user.role === "admin" ||
    (d.team === user.team && (!user.project || d.app === user.project));
  const overview =
    input.revision === key ? null : execute(db, user, "/overview", {}, reports);
  const since =
    !overview &&
    Number.isSafeInteger(input.cursor) &&
    input.cursor >= 0 &&
    input.cursor <= cursor
      ? input.cursor
      : -1;
  const devices = db.devices
    .filter(
      (d) =>
        visible(d) &&
        (d.id === input.focus || (changed.get(d.id) ?? 0) > since),
    )
    .map((d) => {
      const r = reports.get(d.id) || {};
      const { logs, live, ...fields } = r;
      return {
        id: d.id,
        ...fields,
        editorSaveError: editorSaveErrors.get(d.id) || null,
        ...((metadata.get(d.id) ?? 0) > since
          ? { monitor: alerts.rule(d.id), incidents: alerts.read(d.id) }
          : {}),
        online: Date.now() - r.seen < 8000,
        ...(input.focus === d.id
          ? {
              ...(user.role === "viewer" ? {} : { logs, live }),
              samples: metrics.read(d.id),
            }
          : {}),
      };
    });
  if (!overview)
    return { serverTime: Date.now(), cursor, revision: key, updates: devices };
  overview.devices = overview.devices.map((d, i) => ({ ...d, ...devices[i] }));
  if (user.role === "admin") {
    overview.trafficEnabled=!!router;
    overview.profiles = profiles();
    overview.access = accessInfo(db, true);
  }
  if (user.role === "admin")
    overview.channels = channels.map(
      ({ id, team, type, minimum, delayMinutes }) => ({
        id,
        team,
        type,
        minimum,
        delayMinutes,
      }),
    );
  return { ...overview, serverTime: Date.now(), cursor, revision: key };
}

const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  const send = (data, status = 200) => {
    if(status>=400 && data?.error){
      const code=errorCode(data.error);
      if(code)res.setHeader("X-Flow-Error-Code",code);
    }
    const body = JSON.stringify(data);
    if (
      req.url === "/overview" &&
      body?.length > 16384 &&
      /(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers["accept-encoding"] || "")
    ) {
      gzip(body, { level: 1 }, (err, buffer) => {
        if (res.destroyed) return;
        res.writeHead(status, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          Vary: "Accept-Encoding",
          ...(!err ? { "Content-Encoding": "gzip" } : {}),
        });
        res.end(err ? body : buffer);
      });
      return;
    }
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(body);
  };
  try {
    // Keep browser sessions and theme preferences on one loopback origin.
    if (
      req.headers.host === "localhost:" + port &&
      (req.method === "GET" || req.method === "HEAD") &&
      (req.url === "/" || req.url.startsWith("/?"))
    ) {
      res.writeHead(302, {
        Location: "http://" + host + req.url,
        "Cache-Control": "no-store",
      });
      return res.end();
    }
    if (req.headers.host !== host) return send({}, 403);
    if(req.method==="GET" && req.url==="/industrial-time") return send({timestamp:Date.now()});
    if(req.method==="GET" && req.url.startsWith("/api/v1/")) return send(external(store.db,reports,req.url,req.headers.authorization));
    if (
      req.url === "/runtime-data" ||
      req.url === "/runtime-package" ||
      req.url === "/runtime-release" ||
      req.url === "/software-sync"
    )
      return await store.runtimeData(req, res);
    const assetPath = req.url.startsWith("/?") ? "/" : req.url;
    const asset = Object.hasOwn(assets, assetPath) && assets[assetPath];
    if (asset) {
      res.writeHead(200, {
        "Content-Type": asset[1] + "; charset=utf-8",
        "Cache-Control": "no-cache",
        "Content-Security-Policy":
          "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src data:; frame-ancestors 'none'",
      });
      return res.end(fs.readFileSync("public/" + asset[0]));
    }
    if (req.method === "GET" && req.url === "/ready") {
      try {
        await store.sql.query({ text: "SELECT 1", query_timeout: 2000 });
        if(process.env.FLOW_KIT_INDUSTRIAL==="1"){
          const data=await dataStatus();
          const ready=!closing&&data.state==="online"&&data.mqtt==="online";
          return send({ready,engine:data.state,mqtt:data.mqtt},ready?200:503);
        }
        return send({ ready: !closing }, closing ? 503 : 200);
      } catch {
        return send({ ready: false }, 503);
      }
    }
    if (req.method !== "POST") return send({}, 405);
    const auth = req.headers.authorization?.replace(/^Bearer /, "") || "";
    if (
      !auth &&
      req.url !== "/access" &&
      req.url !== "/login" &&
      req.url !== "/exchange"
    )
      return send({}, 401);
    const packageRequest = req.url === "/packages";
    if (
      (packageRequest || req.url === "/software") &&
      identify(store.db, auth)?.role !== "admin"
    )
      return send({}, 403);
    let body = "";
    let bytes = 0;
    req.setEncoding("utf8");
    for await (const part of req) {
      body += part;
      if (
        (bytes += Buffer.byteLength(part)) >
        (packageRequest || req.url === "/software" ? 12582912 : 1500000)
      )
        return send({}, 413);
    }
    let input;
    try {
      input = JSON.parse(body || "{}");
    } catch {
      return send({}, 400);
    }
    if (!input || typeof input !== "object" || Array.isArray(input))
      return send({}, 400);
    if(req.url.startsWith("/api/v1/")){
      const industrial=/^\/api\/v1\/industrial\/(assets|history|aggregate|calls|remote)$/.exec(req.url);
      if(industrial){
        const key=apiKey(store.db,req.headers.authorization);
        const action=industrial[1];
        if(key.app || key.industrial!==true || !store.db.teams.includes(key.team))return send({},403);
        const {asset,property,kind,from,until,before,interval,requestId,name,argument,revision}=input;
        const response=await industrialModel({asset,property,kind,from,until,before,interval,requestId,name,argument,revision,unsPath:input.unsPath,
          team:key.team,actor:"api:"+key.id,action,external:true,canInvoke:key.invoke===true,scope:key.assetScope||null});
        return send(response,action==="remote"?202:200);
      }
      const target=/^\/api\/v1\/devices\/([a-f0-9]{48})\/commands$/.exec(req.url)
      if(!target)return send({},404)
      return send(await serialize(()=>submit(store,reports,channels,commit,req.headers.authorization,target[1],input)),202)
    }
    if (
      req.url === "/runtimes" &&
      ["list", "official", "prepare"].includes(input.action)
    ) {
      if (identify(store.db, auth)?.role !== "admin") return send({}, 403);
      if (input.action === "list") return send(releases.catalog());
      if (input.action === "official") return send(await releases.official());
      return send(await releases.prepare(input.version));
    }
    if (req.url === "/access") {
      if (req.headers.origin && req.headers.origin !== "http://" + host)
        return send({}, 403);
      if (input.action === "status") return send(accessInfo(store.db));
      if (input.action === "bootstrap") {
        // Only the local console may claim a previously empty installation.
        if (
          req.socket.remoteAddress !== "127.0.0.1" ||
          req.headers.origin !== "http://" + host ||
          req.headers["sec-fetch-site"] !== "same-origin" ||
          Object.keys(req.headers).some(
            (k) =>
              k === "forwarded" ||
              k === "x-real-ip" ||
              k.startsWith("x-forwarded-"),
          )
        )
          return send(
            { error: "관리 서버에서 직접 접속해 최초 관리자를 생성하세요." },
            403,
          );
        limitAccess(input.action);
        return await serialize(async () => {
          if (!accessInfo(store.db).firstRun)
            return send(
              { error: "이미 계정이 등록되었습니다. 로그인하세요." },
              409,
            );
          const file = process.env.FLOW_ADMIN_OTP_FILE;
          if (file && !(await checkOtp(store.sql, file, input.otp)))
            return send({ error: "관리자 인증번호를 확인하세요." }, 403);
          const next = copyState(store.db);
          const result = await accounts(next, null, input);
          await commit(next);
          send(result);
        });
      }
      if (!["signup", "forgot", "reset"].includes(input.action))
        return send({}, 403);
      limitAccess(input.action);
      return await serialize(async () => {
        const next = copyState(store.db);
        const result = await accounts(next, null, input);
        await commit(next);
        send(result);
      });
    }
    if (cluster && ["/login", "/exchange"].includes(req.url)) {
      return await serialize(async () => {
        let result, code;
        const collect = (r, c) => {
          result = r;
          code = c;
        };
        if (req.url === "/exchange")
          await exchange(input.ticket, collect, input.otp, store.sql);
        else await login(store.db, input, collect, store.sql);
        if (result.secret) await persistSession(store.sql, result.secret);
        send(result, code);
      });
    }
    if (req.url === "/exchange")
      return await serialize(() =>
        exchange(input.ticket, send, input.otp, store.sql),
      );
    if (req.url === "/login")
      return await login(store.db, input, send, store.sql);
    const run = async () => {
      const db = store.db;
      if (req.url === "/sync") {
        const d = store.byKey.get(hash(auth));
        if (!permits(d, null)) return send({}, 401);
        const result = sync(d, input.report, "HTTP");
        return result ? send(result) : send({}, 400);
      }

      if (req.url === "/logout") {
        if (cluster)
          await store.sql.query(
            "DELETE FROM shared_sessions WHERE key_hash=$1",
            [hash(auth)],
          );
        logout(auth);
        return send({ ok: true });
      }
      if (req.url === "/admin-ticket" && auth === db.admin)
        return send(issueTicket());
      const user = identify(db, auth);
      if (!user) return send({}, 401);
      if (req.url === "/overview-events") {
        return streamChanges(res, () => !closing && identify(store.db, auth), () => revision + ":" + cursor);
      }
      if(req.url==="/usage"){
        const {team,month,action,agentRate,pointRate,version}=input;
        if(user.role!=="admin"||!db.teams.includes(team))return send({},403);
        if(!["view","rates"].includes(action)||typeof month!=="string"||!/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(month))
          return send({error:"조회 월을 확인하세요."},400);
        const current=new Date(Date.now()+32400000).toISOString().slice(0,7);
        if(month>current || (action==="rates" && (month!==current ||
          ![agentRate,pointRate,version].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=1000000000))))
          return send({error:"이번 달 단가와 적용 월을 확인하세요."},400);
        const {rows:agents}=await store.sql.query(`
          WITH bounds AS (SELECT $2::date AS first,($2::date+interval '1 month')::date AS last)
          SELECT id,name, greatest(first,(started AT TIME ZONE 'Asia/Seoul')::date)::text AS first,
            least(last-1,((coalesce(ended,now())-interval '1 microsecond') AT TIME ZONE 'Asia/Seoul')::date)::text AS last,
            ended IS NULL AS active
          FROM agent_usage CROSS JOIN bounds WHERE team=$1
          AND started < (last::timestamp AT TIME ZONE 'Asia/Seoul')
          AND (ended IS NULL OR ended > (first::timestamp AT TIME ZONE 'Asia/Seoul'))
          ORDER BY started`,[team,month+"-01"]);
        return send(await industrialModel({action,team,month,agents,agentRate,pointRate,version,actor:user.name||"admin"},"usage"));
      }
      if(req.url==="/preflight"){
        if(user.role==="viewer")return send({},403)
        return send(preflight(input.flows,input.healthPath))
      }
      if(req.url==="/boards"){
        const {team,action,boardId,boardRevision,layout}=input;
        const admin=user.role==="admin";
        if(!db.teams.includes(team)||(!admin && (user.project||user.team!==team||
           !["viewer","operator"].includes(user.role)||!["boardList","boardLive"].includes(action))))
          return send({error:"대시보드 접근 권한이 없습니다."},403);
        if(!["boardList","boardLive","boardPreview","boardSave","boardPublish","boardWithdraw","boardDelete"].includes(action))
          return send({},400);
        return send(await industrialModel({team,action,boardId,boardRevision,layout,boardRole:user.role,actor:user.name||user.role}));
      }
      if(req.url==="/uns-edge"){
        const {team,id,source,action,expected}=input;
        if(user.role!=="admin"||!db.teams.includes(team))return send({},403);
        const candidates=db.devices.filter(d=>d.team===team&&unsEligible(d));
        if(action==="list")return send({configured:!!(process.env.FLOW_UNS_MQTT_URL&&
            (process.env.FLOW_UNS_KEY_DIR||process.env.FLOW_LOCAL_BROKER_DIR)),
          devices:candidates.map(d=>({id:d.id,name:d.name,link:d.unsLink?.team===team?d.unsLink:null}))});
        const d=candidates.find(x=>x.id===id);
        if(!d||!["assign","remove"].includes(action))return send({},400);
        if(((d.unsLink?.team===team?d.unsLink.revision:null)||"")!==expected)return send({error:"장치 연결 설정이 변경되었습니다. 목록을 새로고침하세요."},409);
        const next=copyState(db),target=next.devices.find(x=>x.id===id);
        if(action==="assign"){
          const link={source,team,read:input.read===true,revision:token()};
          try{await runtimeProfile(team,link);}
          catch{return send({error:"활성 수집원, 산업 브로커 주소, CA 및 수집원 키 파일 권한을 확인하세요."},400);}
          target.unsLink=link;
        }else delete target.unsLink;
        next.audit.unshift({time:Date.now(),team,name:d.name,actor:user.name,event:action==="assign"?
          "UNS 연결 지정 · "+source+(target.unsLink.read?" · 팀 수신":" · 송신"):"UNS 자동 연결 해제"});
        await commit(next);
        return send({ok:true});
      }
      if (req.url === "/industrial") {
        if(String(input.action).startsWith("board"))return send({},400);
        if (user.role !== "admin" || !db.teams.includes(input?.team))
          return send({ error: "팀 관리자 권한이 필요합니다." }, 403);
        const result=await industrialModel({...input, external:false,scope:null,actor:user.name || "admin"});
        if(input.action==="pathCheck")
          return send({...result,devices:pathDevices(store.db.devices,reports,input.team,result.source)});
        return send(result);
      }
      if(req.url==="/platform-status")return send(await status(store,user));
      if (req.url === "/installers") {
        if (user.role !== "admin") return send({}, 403);
        const dir = process.env.FLOW_INSTALLER_DIR || "agent/target";
        const files = installers(process.env.FLOW_PKI_DIR, dir, installerPublicKey);
        if (input.action === "list") return send(files);
        const file = files.find((f) => f.name === input.name);
        if (!file || input.action !== "download") return send({}, 404);
        if (installerPublicKey) {
          let bytes;
          try {
            bytes = await verifiedBytes(dir + "/" + file.name, file.signature, installerPublicKey);
          } catch {
            return send({error:"설치 파일 서명을 확인할 수 없습니다."}, 409);
          }
          res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "Content-Disposition": 'attachment; filename="' + file.name + '"',
            "Content-Length": bytes.length,
            "Cache-Control": "no-store",
          });
          return res.end(bytes);
        }
        const stream = fs.createReadStream(dir + "/" + file.name);
        stream.on("error", () => res.destroy());
        res.once("close", () => stream.destroy());
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": 'attachment; filename="' + file.name + '"',
          "Content-Length": file.size,
          "Cache-Control": "no-store",
        });
        stream.pipe(res);
        return;
      }
      if (packageRequest && input.action === "list")
        return send(managePackages(db, user, input));
      if (req.url === "/admin-ticket")
        return auth === db.admin ? send(issueTicket()) : send({}, 403);
      if (req.url === "/rotate-admin") {
        if (user.role !== "admin") return send({}, 403);
        const next = copyState(db);
        next.admin = token();
        next.audit.unshift({
          time: Date.now(),
          team: db.teams[0],
          name: "관리 서버",
          actor: user.name,
          event: "관리자 키 교체 및 관리자 세션 종료",
        });
        await commit(next);
        revokeAdmins();
        return send({ ok: true });
      }
      if (["/monitor", "/ack"].includes(req.url))
        return send(await alerts.command(req.url, user, db, input));
      if (req.url === "/editor-ticket")
        return send(editor.ticket(input.id, auth));
      if(req.url==="/resource-history"){
        const {ids,minutes,team}=input
        if(!Array.isArray(ids)||!ids.length||ids.length>3||new Set(ids).size!==ids.length||![10,60,360,1440].includes(minutes))return send({error:"조회 범위를 확인하세요."},400)
        if(!ids.every(id=>db.devices.some(d=>d.id===id&&d.team===team&&(user.role==="admin"||(user.team===team&&(!user.project||user.project===d.app))))))return send({error:"장치 접근 권한이 없습니다."},403)
        return send(await metrics.range(ids,minutes))
      }
      if (req.url === "/report")
        return send(await report(store.sql, db, user, input));
      if (req.url === "/logs") return send(await journal.read(user, input));
      if (req.url === "/overview") return send(overview(user, input));
      if (req.url === "/hosts" && input.action === "list")
        return send(hosts(db, user, input, reports, monitorReports));
      if(req.url==="/updates"&&input.action==="list")return send(updates.inventory(db,user,input.team,reports))
      if (req.url === "/devices")
        return send(execute(db, user, req.url, input, reports));
      if (req.url === "/queue" && input.action === "list")
        return send(commands.control(db, user, input));
      const receipt = ["/queue", "/command"].includes(req.url)
        ? await commands.receipt(store.sql, user, req.url, input)
        : null;
      if (receipt?.cached) return send(receipt.cached);
      const next = copyState(db);
      let result;
      if (req.url === "/vault") {
        const change = await vault.command(
          store.sql,
          next,
          user,
          input,
          reports,
        );
        await commit(next, null, change);
        return send({ ok: true });
      }
      if(req.url==="/updates"){
        if(input.action!=="apply")return send({},400)
        result=await updates.update(next,user,input,reports)
      }else if(req.url==="/traffic"){
        if(!router)return send({},404)
        result=router.change(next,user,input)
        if(input.action==="status")return send(result)
      }else if(req.url==="/managed-config"){
        result=configCommand(next,user,input,reports)
        if(input.action==="download")return send(result)
      }else if(req.url==="/api-keys")result=keyCommand(next,user,input);else if(req.url==="/operator-policy")result=configureTeam(next,user,input);else if(req.url==="/notifications"){
        result=await notifications(store.sql,next,user,input,channels)
        if(input.action==="list")return send(result)
      }else if (req.url === "/software") {
        result = software.command(next, user, input);
        if (["list","resume","part"].includes(input.action)) return send(result);
      } else if (req.url === "/runtimes")
        result = releases.switchRuntime(next, user, input, reports);
      else if (req.url === "/accounts") {
        if (
          user.role !== "admin" ||
          ["signup", "forgot", "reset", "bootstrap"].includes(input.action)
        )
          return send({}, 403);
        result = await accounts(next, user, input);
      } else if (req.url === "/hosts")
        result = hosts(next, user, input, reports);
      else if (req.url === "/command" && (input.cloneFrom || input.cutoverTo))
        result = execute(next,user,req.url,input,reports);
      else if (cluster && ["/command", "/queue"].includes(req.url))
        result = await cluster.request(
          next,
          req.url,
          user,
          input,
          res,
          req.headers["x-flow-node"],
        );
      else if (req.url === "/queue")
        result = commands.control(next, user, input);
      else if (req.url === "/fleet-admin") {
        res.setHeader("Cache-Control","no-store");
        result = await fleetAdmin(next,user,input,reports);
      }
      else if (req.url === "/provision")
        result = provision(next, user, input, reports);
      else if (req.url === "/wave")
        result = waveCommand(next, user, input, reports);
      else if (packageRequest) result = managePackages(next, user, input);
      else if (req.url === "/lifecycle")
        result = await lifecycle(next, user, input, reports);
      else if (req.url === "/operations")
        result = await operation(next, user, input, reports);
      else if (
        [
          "/member",
          "/password",
          "/reset-password",
          "/suspend",
          "/end-sessions",
        ].includes(req.url)
      )
        result = await memberCommand(next, user, req.url, input);
      else if (req.url === "/schedule")
        result = schedule(next, user, input, reports);
      else if (req.url === "/cancel") result = cancel(next, user, input.id);
      else result = execute(next, user, req.url, input, reports);
      if (req.url === "/lifecycle" && input.action === "backup") {
        const b = next.catalog.find((x) => x.id === result.id);
        const { cpu, ram, disk, path, factory, line, equipment } = alerts.rule(
          input.id,
        );
        b.monitorSettings = {
          cpu,
          ram,
          disk,
          path: path === b.healthPath ? path : "",
          factory,
          line,
          equipment,
        };
      }
      const settings =
        req.url === "/provision" &&
        input.action === "replace" &&
        next.catalog.find((x) => x.id === input.backup)?.monitorSettings;
      await commit(
        next,
        settings ? { id: input.id, settings } : null,
        null,
        req.url==="/notifications"?result.persist:req.url==="/software"&&input.action==="purge"
          ? ()=>store.sql.query("INSERT INTO software_cleanup(id,created) VALUES ($1,$2)",[input.id,Date.now()])
          : receipt ? () => receipt.save(result) : null,
      );
      if (
        req.url === "/provision" &&
        ["replace", "revoke"].includes(input.action)
      )
        reports.delete(result.previousId || input.id);
      if (req.url === "/hosts" && input.action === "remove") {
        const old = db.instance_hosts.find((h) => h.id === input.id);
        for (const x of old.instances) monitorReports.delete(x.id);
      }
      if (req.url === "/retire") {
        reports.delete(input.id);
        editorSaveErrors.delete(input.id);
        journal.remove(input.id);
        metrics.remove(input.id);
        alerts.remove(input.id);
        changed.delete(input.id);
        metadata.delete(input.id);
      }
      send(result);
    };
    if (["/sync", "/overview", "/devices", "/editor-ticket", "/industrial", "/boards"].includes(req.url))
      await run();
    else await serialize(run);
  } catch (e) {
    if (!Number.isInteger(e.code)) console.error(e.message);
    send(
      { error: Number.isInteger(e.code) ? e.message : "요청 처리 실패" },
      Number.isInteger(e.code) ? e.code : 400,
    );
  }
});
server.on("upgrade", (req, socket, head) =>
  req.url === "/logs/live"
    ? journal.upgrade(req, socket, head)
    : editor.accept(req, socket, head),
);
function started() {
  router?.start();
  console.log("http://" + host + "/");
  process.send?.({ leader: process.pid });
  launch();
}
server.listen(cluster ? 0 : port, "127.0.0.1", () => {
  if (cluster) cluster.listen(port, server.address().port, started);
  else started();
});
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, async () => {
    closing = true;
    for (const t of retryTimers.values()) clearTimeout(t);
    clearInterval(worker);
    clearInterval(scan);
    clearInterval(flush);
    clearInterval(dispatch);
    router?.server.close();
    journal.close();
    editor.close();
    cluster?.close();
    closeBroker();
    server.close();
    // A browser can hold preconnected sockets open across a service restart.
    setTimeout(() => server.closeAllConnections(), 5000).unref();
    for (const p of children.values()) p.kill();
    await sending;
    await queue;
    await metrics.flush();
    await store.sql.end();
  });
