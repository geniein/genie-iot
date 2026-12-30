import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { lab } from "./env.mjs";
for (const count of [3, 5, 10, 15, 20]) {
  const test = spawnSync(process.execPath, ["--test", "m16/runtime.test.mjs"], {
    env: { ...lab(), M16_COUNT: String(count) },
    stdio: "inherit",
  });
  assert.equal(test.status, 0);
}
