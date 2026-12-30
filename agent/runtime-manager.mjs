// One supervisor per instance. Only the trusted Agent owns stdin.
// Docker never receives the device token or a host bind mount.
import net from "node:net";
import fs from "node:fs";
import { spawn, execFileSync, execFile } from "node:child_process";
import { createHash } from "node:crypto";
const root = process.env.RUNTIME_STATE;
const [portText, size, mode] = process.argv.slice(2);
const port = Number(portText);
const sizes = {
  small: ["0.5", "512m"],
  medium: ["1", "1g"],
  large: ["2", "2g"],
};
if (
  !Object.hasOwn(sizes, size) ||
  !Number.isInteger(port) ||
  port < 1024 ||
  port > 65535
)
  throw Error("invalid runtime configuration");
const [cpu, memory] = sizes[size];
const identity = createHash("sha256").update(root).digest("hex");
const name = "fp-red-" + identity.slice(0, 24);
const label = "io.flowplatform.owner";
const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    timeout: 10000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const pinned = mode === "check" ? process.argv[5] : mode;
if (pinned && !/^sha256:[a-f0-9]{64}$/.test(pinned))
  throw Error("invalid runtime image");
const image = docker(
  "image",
  "inspect",
  "--format",
  "{{.Id}}",
  pinned || "flow-platform-runtime:0.7",
);
if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw Error("runtime image missing");
if (mode === "check") {
  const profile = process.env.RUNTIME_PROFILE;
  if (profile) {
    if (!/^[a-zA-Z0-9_-]{1,48}$/.test(profile)) throw Error("invalid profile");
    const inventory = docker(
      "run",
      "--rm",
      "--pull=never",
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--user",
      "1000:1000",
      "--memory",
      "128m",
      "--pids-limit",
      "16",
      "--entrypoint",
      "node",
      image,
      "-e",
      `const fs=require("node:fs"),base=process.argv[1];
       const read=p=>JSON.parse(fs.readFileSync(base+"/"+p));
       const list=Object.entries(read("package-lock.json").packages).filter(([k])=>k).flatMap(([k,m])=>{
        if(m.optional&&!fs.existsSync(base+"/"+k))return [];
        const p=read(k+"/package.json");if(p.version!==m.version)throw Error("version");
        return [{name:p.name,version:p.version,license:typeof p.license==="string"?p.license:"UNKNOWN"}];
       });console.log(JSON.stringify(list.slice(0,200)))`,
      profile === "random" ? "/opt/random" : "/opt/profiles/" + profile,
    );
    fs.writeFileSync(root + "/image-inventory.json", inventory, {
      mode: 0o600,
    });
  }
  console.log(image);
  process.exit(0);
}
if (mode !== image) throw Error("runtime image changed during preparation");
const clients = new Set();
let guard;
function network(policy) {
  if (!policy || policy.mode === "isolated") return "none";
  if (policy.mode === "bridge") return "bridge";
  if (
    policy.mode !== "restricted" ||
    !Array.isArray(policy.rules) ||
    !policy.rules.length ||
    policy.rules.length > 32
  )
    throw Error("network policy");
  guard = docker(
    "run",
    "-d",
    "--rm",
    "--pull=never",
    "--name",
    name + "-guard",
    "--label",
    label + "=" + identity,
    "--network",
    "bridge",
    "--read-only",
    "--cap-drop",
    "ALL",
    "--cap-add",
    "NET_ADMIN",
    "--security-opt",
    "no-new-privileges",
    "--pids-limit",
    "32",
    "--memory",
    "96m",
    "-e",
    "TCP_ALLOW=" + JSON.stringify(policy.rules),
    "flow-network:1",
  );
  for (let i = 0; i < 15; i++) {
    if (docker("logs", guard) === "READY") return "container:" + guard;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  throw Error("network guard unavailable");
}
process.once("exit", () => {
  if (guard)
    try {
      docker("rm", "-f", guard);
    } catch {}
});

let runtime,
  stopping = false,
  timer,
  stats;
const relay =
  'const s=require("net").connect(1880,"127.0.0.1");s.on("error",()=>process.exit(1));s.on("close",()=>process.exit());process.stdin.pipe(s).pipe(process.stdout)';
const server = net.createServer((socket) => {
  if (!runtime || stopping || clients.size >= 32) return socket.destroy();
  const proxy = spawn("docker", ["exec", "-i", name, "node", "-e", relay], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  clients.add(socket);
  socket.on("error", () => socket.destroy());
  proxy.stdin.on("error", () => socket.destroy());
  proxy.on("error", () => socket.destroy());
  proxy.on("close", () => socket.destroy());
  socket.on("close", () => {
    clients.delete(socket);
    proxy.stdin.end();
    proxy.kill();
  });
  socket.pipe(proxy.stdin);
  proxy.stdout.pipe(socket);
});
function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  clearInterval(stats);
  server.close();
  for (const socket of clients) socket.destroy();
  if (!runtime) process.exit();
  runtime.stdin.end();
  runtime.kill("SIGTERM");
  setTimeout(() => {
    try {
      removeOwned();
    } catch {}
    process.exit(1);
  }, 3200).unref();
}
function removeOwned() {
  const ids = docker(
    "ps",
    "-aq",
    "--no-trunc",
    "--filter",
    "name=^/" + name + "$",
    "--filter",
    "label=" + label + "=" + identity,
  );
  if (/^[0-9a-f]{64}$/.test(ids)) docker("rm", "-f", ids);
  const old = docker(
    "ps",
    "-aq",
    "--no-trunc",
    "--filter",
    "name=^/" + name + "-guard$",
    "--filter",
    "label=" + label + "=" + identity,
  );
  if (/^[0-9a-f]{64}$/.test(old)) docker("rm", "-f", old);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
process.stdin.once("end", stop);
process.stdout.on("error", stop);
process.stderr.on("error", stop);
process.stdin.setEncoding("utf8");
let line = "";
process.stdin.on("data", (chunk) => {
  if (runtime || stopping) return;
  line += chunk;
  if (line.length > 4000000) throw Error("configuration too large");
  if (!line.includes("\n")) return;
  process.stdin.removeAllListeners("data");
  const config = JSON.parse(line);
  if (
    !Array.isArray(config.flows) ||
    !Object.keys(config.env).every((k) => /^FLOW_[A-Z0-9_]+$/.test(k))
  )
    throw Error("invalid configuration");
  if (config.volumeId != null && !/^[a-f0-9]{48}$/.test(config.volumeId))
    throw Error("invalid volume ID");
  const volume = config.volumeId
    ? "fp-data-" + config.volumeId
    : name + "-data";
  if (config.volumeId) docker("volume", "inspect", volume);
  fs.rmSync(root + "/runtime-stats.json", { force: true });
  removeOwned();
  server.listen(port, "127.0.0.1", () => {
    if (stopping) return;
    runtime = spawn("docker", [
      "run",
      "--rm",
      "--pull=never",
      "--init",
      "-i",
      "--name",
      name,
      "--label",
      label + "=" + identity,
      "--read-only",
      "--user",
      "1000:1000",
      "--network",
      network(config.network),
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--cpus",
      cpu,
      "--memory",
      memory,
      "--memory-swap",
      memory,
      "--pids-limit",
      "128",
      "--tmpfs",
      "/tmp:rw,nosuid,nodev,size=64m,mode=1777",
      "--mount",
      "type=volume,source=" + volume + ",target=/data",
      "--log-opt",
      "max-size=5m",
      "--log-opt",
      "max-file=2",
      image,
    ]);
    runtime.stdout.pipe(process.stdout);
    runtime.stderr.pipe(process.stderr);
    runtime.stdin.on("error", () => {});
    runtime.stdin.write(JSON.stringify(config) + "\n");
    runtime.once("close", (code) => process.exit(code ?? 1));
    stats = setInterval(() => {
      if (stopping) return;
      execFile(
        "docker",
        ["stats", "--no-stream", "--format", "{{json .}}", name],
        { timeout: 6000 },
        (error, data) => {
          if (error || stopping) return;
          try {
            const m = JSON.parse(data);
            const sample = {
              container: m.ID,
              cpu: parseFloat(m.CPUPerc),
              ram: parseFloat(m.MemPerc),
              pids: Number(m.PIDs),
            };
            fs.writeFileSync(root + "/.stats.tmp", JSON.stringify(sample), {
              mode: 0o600,
            });
            fs.renameSync(root + "/.stats.tmp", root + "/runtime-stats.json");
          } catch {}
        },
      );
    }, 10000);
    if (config.settings.disableEditor === false) {
      let reading = false;
      timer = setInterval(() => {
        if (reading || stopping) return;
        reading = true;
        execFile(
          "docker",
          ["exec", name, "cat", "/data/flows.json"],
          { maxBuffer: 1000000, timeout: 1500 },
          (error, data) => {
            reading = false;
            if (error || stopping) return;
            try {
              if (Array.isArray(JSON.parse(data))) {
                fs.writeFileSync(root + "/.runtime-live", data, {
                  mode: 0o600,
                });
                fs.renameSync(root + "/.runtime-live", root + "/flows.json");
              }
            } catch {}
          },
        );
      }, 1800);
    }
  });
});
