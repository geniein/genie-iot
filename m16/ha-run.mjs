import { lab } from "./env.mjs";
import { spawnSync } from "node:child_process";
const env = { ...lab(), FLOW_CLUSTER: "1", FLOW_BROKER_PAIR: "1" };
const result = spawnSync(
  process.execPath,
  ["--test", "--test-concurrency=1", ...process.argv.slice(2)],
  { env, stdio: "inherit" },
);
process.exitCode = result.status ?? 1;
