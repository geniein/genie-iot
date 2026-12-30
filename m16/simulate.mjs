import { mixed } from "./mixed.mjs";
import net from "node:net";
import mqtt from "mqtt";
import pg from "pg";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { createHistogram } from "node:perf_hooks";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { hash, token } from "../fleet.mjs";
import { tlsFixture } from "../tls-fixture.mjs";

export async function run(
  password,
  args,
  { ordered = false, hosted = 0 } = {},
) {
  const [
    target = 100,
    seconds = 30,
    batch = Math.min(target, 100),
    warmup = 5,
  ] = args.map(Number);
  for (const [n, min, max] of [
    [target, 1, 10000],
    [seconds, 10, 259200],
    [batch, 1, Math.min(1000, target)],
    [warmup, 0, 600],
  ])
    assert.ok(Number.isInteger(n) && n >= min && n <= max, "Invalid workload");
  const port = 43616,
    dbUrl = "postgres://lab:" + password + "@127.0.0.1:56416/m16";
  const sql = new pg.Client({
    connectionString: dbUrl,
    connectionTimeoutMillis: 5000,
  });
  const admin = token(),
    runId = Date.now() + "-" + token().slice(0, 8);
  const out = "recordings/m16/" + runId;
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(".m16/lock", String(process.pid), { flag: "wx" });
  const dir = fs.mkdtempSync(".m16/run-");
  const schema = "flow_" + hash(path.resolve(dir)).slice(0, 20);
  let runtime;
  const clients = [],
    hist = createHistogram();
  let pressure = 0;
  const m = {
    target,
    connected: 0,
    applied: 0,
    confirmed: 0,
    sent: 0,
    received: 0,
    timeouts: 0,
    tx: 0,
    rx: 0,
    errors: 0,
    drops: 0,
  };
  let server,
    monitor,
    stopping = false,
    abort = "",
    connectedDB = false,
    ready = 0,
    acked = 0;
  const stop = () => {
    abort = "Interrupted";
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  const check = () => {
    if (abort) throw Error(abort);
    if (server?.exitCode != null || server?.signalCode)
      throw Error("Server stopped");
  };
  async function until(fn, ms) {
    const end = performance.now() + ms;
    while (!(await fn())) {
      check();
      if (performance.now() > end)
        throw Error("Deadline: " + fn.toString().slice(0, 100));
      await wait(100);
    }
  }
  const results = {
    ordered,
    runId,
    target,
    seconds,
    batch,
    warmup,
    tls: true,
    interval: 1100,
    rate: 50,
    node: process.version,
    passed: false,
  };
  function sample() {
    try {
      const level = Number(
        execFileSync("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], {
          encoding: "utf8",
        }),
      );
      pressure = level >= 2 ? pressure + 1 : 0;
      if (level >= 4 || pressure >= 3) abort = "Memory pressure";
      const disk = fs.statfsSync(".");
      if (disk.bavail / disk.blocks < 0.2) abort = "Low disk space";
      const processes = execFileSync(
        "ps",
        ["-o", "pid=,rss=,%cpu=", "-p", process.pid + "," + server.pid],
        { encoding: "utf8" },
      );
      for (const line of processes.trim().split("\n")) {
        const [pid, rss, cpu] = line.trim().split(/\s+/).map(Number);
        const prefix = pid === process.pid ? "generator" : "server";
        m[prefix + "_rss"] = rss * 1024;
        m[prefix + "_cpu"] = cpu;
      }
      for (const p of [50, 95, 99])
        m["p" + p] = hist.count ? hist.percentile(p) / 1000 : 0;
      Object.assign(m, { disk_free: disk.bavail * disk.bsize, running: 1 });
      fs.appendFileSync(
        out + "/samples.jsonl",
        JSON.stringify({ at: Date.now(), ...m }) + "\n",
      );
      fs.writeFileSync(
        ".m16/metrics/tmp",
        Object.entries(m)
          .map(([k, v]) => "m16_" + k + " " + v + "\n")
          .join(""),
      );
      fs.renameSync(".m16/metrics/tmp", ".m16/metrics/current");
    } catch (e) {
      abort = e.message;
    }
  }
  try {
    for (const p of [port, port + 100, port + 200, 47616, 48616]) {
      const probe = net.createServer();
      probe.listen(p, "127.0.0.1");
      await once(probe, "listening");
      probe.close();
    }
    await sql.connect();
    connectedDB = true;
    assert.equal(
      (await sql.query("select current_database() db")).rows[0].db,
      "m16",
    );
    const cert = tlsFixture(dir, undefined, 4),
      ca = fs.readFileSync(cert.MQTT_CA);
    const keys = Array.from({ length: target }, () => token());
    const devices = keys.map((key, i) => ({
      id: "d" + i,
      key: hash(key),
      name: "M16-" + i,
      group: i < batch ? "batch" : "other",
      generation: 2,
      running: true,
      versions: [
        { flows: [{ id: "base", type: "tab", label: "base" }], env: {} },
      ],
    }));
    fs.writeFileSync(dir + "/db.json", JSON.stringify({ admin, devices }), {
      mode: 0o600,
    });
    if (hosted) runtime = mixed(hosted, dir, out);
    server = spawn(process.execPath, ["server.mjs"], {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        ...runtime?.env,
        STATE: dir,
        PORT: String(port),
        DATABASE_URL: dbUrl,
        ...cert,
        MQTT_TLS_PORT: "47616",
        EDITOR_TLS_PORT: "48616",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    await once(server.stdout, "data", { signal: AbortSignal.timeout(60000) });
    const post = async (route, body) => {
      const res = await fetch("http://127.0.0.1:" + port + "/" + route, {
        method: "POST",
        headers: { authorization: "Bearer " + admin },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
      assert.equal(res.status, 200, route);
      return res.json();
    };
    monitor = setInterval(sample, 5000);
    sample();
    if (runtime) await runtime.boot(post, until);
    function open(i) {
      const topic = devices[i].key.slice(0, 22);
      const c = mqtt.connect("mqtts://127.0.0.1:47616", {
        clientId: topic,
        username: "device",
        password: keys[i],
        ca,
        keepalive: 15,
        protocolVersion: 4,
        clean: true,
        reconnectPeriod: 1000,
        resubscribe: false,
      });
      const state = { client: c };
      clients.push(state);
      let seq = 0,
        sentAt = 0,
        subscribed = false,
        first = true,
        accepted = false;
      const report = {
        stateError: false,
        failure: "",
        reconnects: 0,
        restarts: 0,
        recovered: false,
        probePath: "",
        probeCode: 0,
        probeMs: 0,
        healthPassed: "",
        agentUptime: 0,
        port: 1880,
        autoRenew: false,
        archiveCapable: true,
        cpuModel: "arm64",
        cpuThreads: 4,
        activeProfile: "",
        runtimePid: 2000 + i,
        volumeApplied: null,
        generation: 2,
        current: 1,
        status: "실행 중",
        agent: "0.12.0",
        healthCapable: true,
        probeCapable: true,
        hostName: "sim-" + i,
        os: "Linux",
        arch: "aarch64",
        runtimeDriver: "process",
        redVersion: "4.1.20",
        cpu: 12,
        total: 4096,
        memory: 1024,
        disk: 30,
        restartLimitApplied: 3,
        retriesUsed: 0,
        logs: [],
        equipment: [],
      };
      function publish() {
        if (stopping || !subscribed) return;
        report.agentUptime = Math.floor(process.uptime());
        const payload = JSON.stringify({ seq: ++seq, report });
        sentAt = performance.now();
        m.sent++;
        m.tx += Buffer.byteLength(payload);
        state.timer = setTimeout(() => {
          m.timeouts++;
          sentAt = 0;
          state.timer = setTimeout(publish, 1100);
        }, 3000);
        c.publish(topic + "/report", payload);
      }
      c.on("error", (e) => {
        if (!stopping && ++m.errors === 1) console.error(e.message);
      });
      c.on("connect", () =>
        c.subscribe(topic + "/desired", (e, grants) => {
          if (stopping || !c.connected) return;
          if (e || grants?.[0]?.qos !== 0) {
            abort = "Subscription failed";
            return;
          }
          subscribed = true;
          m.connected++;
          publish();
        }),
      );
      c.on("close", () => {
        if (subscribed) {
          subscribed = false;
          m.connected--;
          if (!stopping) m.drops++;
        }
        clearTimeout(state.timer);
        sentAt = 0;
      });
      c.on("message", (name, data) => {
        if (stopping || !sentAt || name !== topic + "/desired") return;
        const cmd = JSON.parse(data);
        if (cmd.seq !== seq) return;
        hist.record(
          Math.max(1, Math.round(1000 * (performance.now() - sentAt))),
        );
        sentAt = 0;
        clearTimeout(state.timer);
        m.received++;
        m.rx += data.length;
        if (first) {
          first = false;
          ready++;
        }
        if (ordered && cmd.generation >= 4) {
          if (
            i >= batch ||
            cmd.version !== 2 ||
            cmd.generation < report.generation ||
            cmd.generation > report.generation + 1 ||
            cmd.generation > 5 ||
            cmd.running !== (cmd.generation === 5)
          ) {
            abort = "Queue order violation";
            return;
          }
          if (cmd.generation > report.generation) {
            report.status = cmd.running ? "실행 중" : "중지됨";
            report.generation = cmd.generation;
          }
          state.timer = setTimeout(publish, 1100);
          return;
        }
        if (
          cmd.generation < report.generation ||
          cmd.generation > 3 ||
          !cmd.running
        ) {
          abort = "Unexpected desired state";
          return;
        }
        if (cmd.generation === 3) {
          if (i >= batch || cmd.version !== 2) {
            abort = "Wrong deployment";
            return;
          }
          if (report.generation === 2) {
            if (cmd.flows?.[0]?.id !== "m16") {
              abort = "Missing flows";
              return;
            }
            report.current = 2;
            report.generation = 3;
            m.applied++;
          } else if (!accepted) {
            accepted = true;
            acked++;
          }
        }
        state.timer = setTimeout(publish, 1100);
      });
    }
    console.log("Connecting", target, runId);
    for (let i = 0; i < target; i++) {
      check();
      open(i);
      await wait(20);
    }
    await until(() => ready === target, 30000);
    const startWarm = performance.now();
    await until(
      () => performance.now() >= startWarm + warmup * 1000,
      warmup * 1000 + 1000,
    );
    const start = performance.now();
    const baseReceived = m.received;
    hist.reset();
    const subset = devices.slice(0, batch);
    const request = {
      action: "deploy",
      id: "d0",
      ids: subset.map((d) => d.id),
      group: "batch",
      expected: Object.fromEntries(subset.map((d) => [d.id, 2])),
      requestId: token(),
      flows: [{ id: "m16", type: "tab", label: "M16" }],
    };
    const applied = await post("command", request);
    assert.equal(applied.count, batch);
    assert.deepEqual(await post("command", request), applied);
    results.queuedMs = Math.round(performance.now() - start);
    await until(async () => {
      if (acked < batch) return false;
      m.confirmed = Number(
        (
          await sql.query(
            "SELECT count(*) FROM " +
              schema +
              ".releases WHERE version=2 AND metadata->>'outcome'='success' AND metadata->>'batch'=$1",
            [applied.batch],
          )
        ).rows[0].count,
      );
      return m.confirmed === batch;
    }, 60000);
    results.confirmedMs = Math.round(performance.now() - start);
    console.log("Confirmed", m.confirmed, results.confirmedMs + "ms");
    if (ordered) {
      const since = performance.now();
      const groups = new Map();
      for (let j = 0; j < batch; j += 20) {
        await Promise.all(
          subset.slice(j, j + 20).map(async ({ id }) => {
            const body = {
              action: "enqueue",
              team: "기본 팀",
              id,
              expected: 3,
              steps: [{ action: "stop" }, { action: "start" }],
              requestId: token(),
            };
            const accepted = await post("queue", body);
            assert.deepEqual(await post("queue", body), accepted);
            groups.set(id, accepted.group);
          }),
        );
      }
      await until(async () => {
        const { rows } = await sql.query(
          "SELECT instance,entries FROM " + schema + ".agent_queues",
        );
        if (
          rows.filter(
            (r) =>
              groups.has(r.instance) &&
              r.entries[0]?.generation === 5 &&
              r.entries[0].status === "success",
          ).length !== batch
        )
          return false;
        for (const { instance, entries } of rows) {
          if (!groups.has(instance)) continue;
          assert.deepEqual(
            entries
              .filter((x) => x.ordered)
              .map((x) => [
                x.group,
                x.action,
                x.generation,
                x.attempts,
                x.status,
              ]),
            [
              [groups.get(instance), "start", 5, 1, "success"],
              [groups.get(instance), "stop", 4, 1, "success"],
            ],
          );
        }
        return true;
      }, 120000);
      results.queueMs = Math.round(performance.now() - since);
      results.orderedConfirmed = batch * 2;
    }
    if (runtime) results.mixed = await runtime.hold(seconds, post, check, sql);
    await until(
      () => performance.now() - start >= seconds * 1000,
      seconds * 1000 + 1000,
    );
    sample();
    check();
    results.durationMs = Math.round(performance.now() - start);
    results.reportsPerSecond = Number(
      (((m.received - baseReceived) * 1000) / results.durationMs).toFixed(2),
    );
    assert.equal(m.connected, target);
    assert.equal(m.drops + m.errors + m.timeouts, 0);
    assert.ok(m.p95 <= 1100);
    assert.ok(results.reportsPerSecond >= target * 0.75, "Report rate too low");
    results.passed = true;
  } catch (e) {
    results.failure = e.message;
    throw e;
  } finally {
    stopping = true;
    clearInterval(monitor);
    results.metrics = { ...m };
    for (const s of clients) {
      clearTimeout(s.timer);
      s.client.end(true);
    }
    if (server && server.exitCode === null && !server.signalCode) {
      server.kill();
      await once(server, "exit", { signal: AbortSignal.timeout(8000) }).catch(
        () => server.kill("SIGKILL"),
      );
    }
    try {
      if (runtime) await runtime.cleanup();
      if (connectedDB)
        await sql.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    } finally {
      await sql.end();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.writeFileSync(out + "/result.json", JSON.stringify(results, null, 2));
      console.log(JSON.stringify(results));
      fs.rmSync(".m16/lock");
      process.off("SIGTERM", stop);
      process.off("SIGINT", stop);
    }
  }
}
