import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
const key = process.env.DEVICE_TOKEN;
if (!/^[a-f0-9]{48}$/.test(key)) throw Error("DEVICE_TOKEN이 필요합니다.");
const port = Number(process.env.RED_PORT || 1880);
const dir = path.resolve(process.env.STATE || ".state", key.slice(0, 16));
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const settings = dir + "/settings.cjs";
fs.writeFileSync(
  settings,
  "module.exports={uiHost:'127.0.0.1',disableEditor:true,httpAdminRoot:false,flowFile:'flows.json'}",
);
let child,
  current = 0,
  generation = 0,
  status = "연결 중",
  closing = false;
async function stop() {
  const p = child;
  if (!p) return;
  const exit = new Promise((resolve) => p.once("exit", resolve));
  p.kill();
  const timer = setTimeout(() => p.kill("SIGKILL"), 5000);
  await exit;
  clearTimeout(timer);
}
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    closing = true;
    await stop();
    process.exit();
  });
async function apply(cmd) {
  if (cmd.generation === generation) return;
  await stop();
  if (closing) return;
  if (cmd.flows) {
    fs.writeFileSync(dir + "/next.json", JSON.stringify(cmd.flows));
    fs.renameSync(dir + "/next.json", dir + "/flows.json");
    current = cmd.version;
  }
  generation = cmd.generation;
  if (!cmd.running) {
    status = "중지됨";
    return;
  }
  status = "시작 중";
  const p = (child = spawn(
    process.execPath,
    [
      "agent/runtime/node_modules/node-red/red.js",
      "--userDir",
      dir,
      "--settings",
      settings,
      "--port",
      String(port),
    ],
    {
      env: { HOME: dir, PATH: process.env.PATH, LANG: "C" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  ));
  p.stdout.on("data", (data) => {
    process.stdout.write(data);
    if (data.toString().includes("Started flows")) status = "실행 중";
  });
  p.stderr.pipe(process.stderr, { end: false });
  p.once("exit", () => {
    child = null;
    status = "프로세스 종료";
  });
}
while (!closing) {
  try {
    const response = await fetch(
      "http://127.0.0.1:" + (process.env.PORT || 3100) + "/sync",
      {
        method: "POST",
        headers: { Authorization: "Bearer " + key },
        body: JSON.stringify({ report: { current, status } }),
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!response.ok) throw Error("HTTP " + response.status);
    await apply(await response.json());
  } catch (e) {
    console.error(e.message);
  }
  await wait(1500);
}
