// Only a deployment document arrives on stdin. No device credentials enter the runtime.
const fs = require("node:fs");
const { spawn } = require("node:child_process");
let line = "",
  child,
  closing = false;
function stop() {
  closing = true;
  if (child) child.kill("SIGTERM");
  else process.exit(0);
}
process.on("SIGTERM", stop);
process.stdin.once("end", stop);
process.stdin.setEncoding("utf8");
function write(file, content) {
  const tmp = file + "." + require("node:crypto").randomUUID();
  fs.writeFileSync(tmp, content, { flag: "wx", mode: 0o600 });
  fs.renameSync(tmp, file);
}
process.stdin.on("data", (part) => {
  if (child || closing) return;
  line += part;
  if (!line.includes("\n")) return;
  const { settings, flows, env, version } = JSON.parse(line);
  let prior = "";
  try {
    prior = fs.readFileSync("/data/.version", "utf8");
  } catch {}
  if (prior !== String(version) || !fs.existsSync("/data/flows.json")) {
    write("/data/flows.json", JSON.stringify(flows));
    write("/data/.version", String(version));
  }
  if(settings.flowUns)settings.nodesDir=["/opt/industrial",...[settings.nodesDir].filter(Boolean)];
  write("/tmp/settings.cjs", "module.exports=" + JSON.stringify(settings));
  child = spawn(
    process.execPath,
    [
      "/app/node_modules/node-red/red.js",
      "--userDir",
      "/data",
      "--settings",
      "/tmp/settings.cjs",
      "--port",
      "1880",
    ],
    {
      env: { ...process.env, ...env },
      stdio: ["ignore", "inherit", "inherit"],
    },
  );
  child.once("exit", (code) => process.exit(code ?? 1));
});
