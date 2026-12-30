import { run } from "./simulate.mjs";
import { lab } from "./env.mjs";
import { onAC } from "./mixed.mjs";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
if (process.argv[2] === "status" || process.argv[2] === "stop") {
  const status = JSON.parse(fs.readFileSync(".m16/soak.json"));
  console.log(status);
  if (process.argv[2] === "stop") {
    assert.equal(fs.readFileSync(".m16/soak.lock", "utf8"), String(status.pid));
    fs.writeFileSync(".m16/soak.stop", String(status.pid));
  }
  process.exit();
}
const password = new URL(lab().DATABASE_URL).password;
if (process.argv[2] === "smoke") {
  await run(password, [500, 30, 500, 3], { ordered: true, hosted: 10 });
} else {
  const status = ".m16/soak.json";
  const log = (state) => {
    fs.writeFileSync(
      status,
      JSON.stringify({ pid: process.pid, at: new Date(), ...state }, null, 2),
    );
    console.log(state);
  };
  fs.writeFileSync(".m16/soak.lock", String(process.pid), { flag: "wx" });
  let stop = false;
  for (const sig of ["SIGINT", "SIGTERM"])
    process.on(sig, () => {
      stop = true;
    });
  const completed = [];
  fs.rmSync(".m16/soak.stop", { force: true });
  const poll = setInterval(() => {
    if (!stop && fs.existsSync(".m16/soak.stop")) process.emit("SIGINT");
  }, 2000);
  try {
    for (const hours of [2, 8, 24, 72]) {
      log({ phase: "waiting for AC", hours, completed });
      while (!onAC() && !stop) await wait(10000);
      assert.ok(!stop, "Cancelled");
      const awake = spawn("caffeinate", ["-is", "-w", String(process.pid)]);
      try {
        log({ phase: "running", hours, completed });
        await run(password, [500, hours * 3600, 500, 120], {
          ordered: true,
          hosted: 10,
        });
        completed.push(hours);
      } finally {
        awake.kill();
      }
    }
    log({ phase: "passed", completed });
  } catch (e) {
    log({ phase: "stopped", completed, reason: e.message });
    throw e;
  } finally {
    clearInterval(poll);
    fs.rmSync(".m16/soak.lock", { force: true });
  }
}
