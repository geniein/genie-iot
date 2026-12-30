import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
const root = process.cwd();
const win = process.platform === "win32";
const state = win
  ? path.join(process.env.ProgramData, "FlowAgent")
  : "/var/lib/flow-agent";
const cfg = path.join(root, "config");
const agent = path.join(
  root,
  "agent/target/release/flow-agent" + (win ? ".exe" : ""),
);
Object.assign(process.env, {
  PATH: path.join(root, "bin") + path.delimiter + process.env.PATH,
  STATE: state,
  OFFLINE_START: "1",
  RED_PORT: "1880",
  MQTT_HOST: fs.readFileSync(path.join(cfg, "host"), "utf8").trim(),
  MQTT_TLS_PORT: "8883",
  EDITOR_TLS_PORT: "9443",
  MQTT_CA: path.join(cfg, "ca.pem"),
  DEVICE_TOKEN_FILE: path.join(cfg, "device.token"),
  DEVICE_CERT: path.join(cfg, "device.pem"),
  DEVICE_KEY: path.join(cfg, "device.key"),
});
if (fs.existsSync("update.pub")) {
  Object.assign(process.env, {
    UPDATE_PUBLIC_KEY: path.resolve("update.pub"),
    UPDATE_HOME: path.join(state, "updates"),
    UPDATE_SOURCE: fs.readFileSync("update.url", "utf8").trim(),
  });
  await import("../supervisor.mjs");
} else {
  const child = spawn(agent, [], { stdio: ["ignore", "ignore", "inherit"] });
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => child.kill("SIGTERM"));
  child.once("exit", (code) => {
    process.exitCode = code ?? 1;
  });
}
