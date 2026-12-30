import { lab, docker } from "./env.mjs";
import fs from "node:fs";
import path from "node:path";
import { hash } from "../fleet.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
export const onAC = () =>
  execFileSync("pmset", ["-g", "batt"], { encoding: "utf8" }).includes(
    "'AC Power'",
  );
export function mixed(count, dir, out) {
  const env = { ...lab(), FLOW_CLUSTER: "1", FLOW_BROKER_PAIR: "1" };
  const ports = Array.from({ length: count }, (_, i) => 41501 + i);
  const ids = [];
  async function probe() {
    await Promise.all(
      ports.map(async (p) => {
        const r = await fetch("http://127.0.0.1:" + p + "/probe", {
          signal: AbortSignal.timeout(5000),
        });
        assert.equal(await r.text(), "m16-ok");
      }),
    );
  }
  async function boot(post, until) {
    for (const port of ports)
      ids.push(
        (
          await post("register", {
            port,
            name: "Hosted-" + port,
            runtime: "docker",
            group: "hosted",
          })
        ).id,
      );
    const ready = (version) =>
      until(async () => {
        const rows = (await post("devices", {})).filter((x) =>
          ids.includes(x.id),
        );
        return (
          rows.length === count &&
          rows.every(
            (d) =>
              d.online &&
              d.status === "실행 중" &&
              d.applied === d.generation &&
              d.current === version &&
              !d.failure,
          )
        );
      }, 90000);
    await ready(0);
    const flows = [
      { type: "tab", id: "a", label: "soak" },
      {
        type: "http in",
        id: "b",
        method: "get",
        url: "/probe",
        z: "a",
        wires: [["c"]],
      },
      {
        id: "c",
        type: "function",
        z: "a",
        func: "msg.payload='m16-ok';return msg",
        wires: [["d"]],
      },
      { id: "d", type: "http response", z: "a", wires: [] },
    ];
    await Promise.all(
      ids.map((id) => post("command", { action: "deploy", id, flows })),
    );
    await ready(1);
    await probe();
  }
  async function hold(seconds, post, check, sql) {
    const begin = Date.now();
    let last = begin,
      cycles = 0;
    const rss = [],
      fds = [],
      dbCounts = [];
    do {
      check();
      if (seconds >= 7200 && !onAC()) throw Error("AC disconnected");
      if (Date.now() - last > 90000) throw Error("Observation gap");
      last = Date.now();
      await probe();
      const current = (await post("devices", {})).filter((d) =>
        ids.includes(d.id),
      );
      assert.ok(
        current.length === count &&
          current.every(
            (d) =>
              d.online &&
              d.status === "실행 중" &&
              d.current === 1 &&
              d.applied === d.generation &&
              !d.failure,
          ),
      );
      const db = await sql.query(
        "SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database()",
      );
      const used = process.memoryUsage().rss;
      const fd = Number(
        execFileSync("lsof", ["-nP", "-p", String(process.pid)], {
          encoding: "utf8",
        }).split("\n").length,
      );
      const vm = docker(
        "exec",
        "flow-m16-db-1",
        "awk",
        "/MemAvailable/{a=$2}/MemTotal/{t=$2}END{print a/t}",
        "/proc/meminfo",
      );
      assert.ok(Number(vm) > 0.25, "VM pressure");
      fs.appendFileSync(
        out + "/mixed.jsonl",
        JSON.stringify({
          at: last,
          probes: count,
          db: db.rows[0].n,
          used,
          fd,
          vm,
        }) + "\n",
      );
      rss.push(used);
      fds.push(fd);
      dbCounts.push(db.rows[0].n);
      if (++cycles > 20) {
        assert.ok(
          db.rows[0].n <= Math.max(...dbCounts.slice(0, 10)) + 10,
          "DB connection growth",
        );
        assert.ok(
          used < Math.max(...rss.slice(0, 10)) * 2,
          "Generator RSS doubled",
        );
        assert.ok(
          fd < Math.max(...fds.slice(0, 10)) + 100,
          "Generator FD growth",
        );
      }
      await wait(
        Math.min(30000, Math.max(0, seconds * 1000 - (Date.now() - begin))),
      );
    } while (Date.now() - begin < seconds * 1000);
    assert.ok(Date.now() - last < 90000, "Final observation gap");
    await probe();
    return { count, cycles, wallMs: Date.now() - begin };
  }
  async function cleanup() {
    await wait(1200);
    for (const part of fs
      .readdirSync(dir)
      .filter((s) => /^[a-f0-9]{16}$/.test(s))) {
      const name = "fp-red-" + hash(path.resolve(dir, part)).slice(0, 24);
      try {
        docker("rm", "-f", name);
      } catch {}
      try {
        docker("volume", "rm", name + "-data");
      } catch {}
    }
  }
  return { env, boot, hold, cleanup };
}
