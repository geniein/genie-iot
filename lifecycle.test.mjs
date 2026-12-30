import { chromium } from "playwright-core";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";
import { testAdmin } from "./test-admin.mjs";
import { connect } from "./storage.mjs";
import { hash } from "./fleet.mjs";
const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
async function stop(p) {
  if (p?.exitCode === null) {
    p.kill();
    await once(p, "exit");
  }
}
test(
  "M9·10 승인, 재시도 정책, 패키지, Docker 사양 변경, 백업과 격리 복제",
  { timeout: 170000 },
  async (t) => {
    const env = {
      ...process.env,
      PORT: "43123",
      STATE: fs.mkdtempSync(".state-test-"),
    };
    let server = spawn(process.execPath, ["server.mjs"], {
        env,
        stdio: ["ignore", "pipe", "inherit"],
      }),
      agent;
    const volumes = new Set();
    t.after(async () => {
      await stop(agent);
      await stop(server);
      await wait(900);
      const sql = await connect();
      const schema = "flow_" + hash(path.resolve(env.STATE)).slice(0, 20);
      for (const { settings } of (
        await sql.query("select settings from " + schema + ".instances")
      ).rows)
        if (settings.volumeId) volumes.add("fp-data-" + settings.volumeId);
      for (const dir of fs
        .readdirSync(env.STATE)
        .filter((x) => /^[a-f0-9]{16}$/.test(x))) {
        const name =
          "fp-red-" + hash(path.resolve(env.STATE, dir)).slice(0, 24);
        try {
          docker("rm", "-f", name);
        } catch {}
        volumes.add(name + "-data");
      }
      for (const v of volumes)
        try {
          docker("volume", "rm", v);
        } catch {}
      await sql.query("drop schema " + schema + " cascade");
      await sql.end();
      fs.rmSync(env.STATE, { force: true, recursive: true });
    });
    let admin = await testAdmin(server, env);
    async function call(route, data = {}, code = 200, key = admin) {
      const res = await fetch("http://127.0.0.1:" + env.PORT + "/" + route, {
        method: "POST",
        headers: { authorization: "Bearer " + key },
        body: JSON.stringify(data),
      });
      const value = await res.json();
      assert.equal(res.status, code, route + " " + (value.error || ""));
      return value;
    }
    const get = async (id) => (await call("devices")).find((d) => d.id === id);
    const until = async (id, check) => {
      let d;
      for (let i = 0; i < 100; i++) {
        d = await get(id);
        if (check(d)) return d;
        await wait(400);
      }
      assert.fail(
        [d.status, d.failure, d.generation, d.applied, d.runtimeSize].join(" "),
      );
    };
    const ready = (d) =>
      d.online &&
      d.status === "실행 중" &&
      d.generation === d.applied &&
      !d.failure;
    const remote = await call("register", {
      name: "Edge",
      pendingApproval: true,
    });
    const approval = { id: remote.id, expected: 1 };
    await call("approve-device", approval, 409);
    const pending = await call(
      "sync",
      { report: { status: "연결" } },
      200,
      remote.secret,
    );
    assert.deepEqual(pending, {
      deviceName:"Edge",
      awaitingApproval: true,
      generation: 0,
      running: false,
    });
    agent = spawn("agent/target/debug/flow-agent", [], {
      env: { ...env, RED_PORT: "41923", DEVICE_TOKEN: remote.secret },
      stdio: "inherit",
    });
    await until(
      remote.id,
      (d) => d.cpuThreads > 0 && d.agent && d.status === "등록 승인 대기",
    );
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 1440, height: 990 },
    });
    page.setDefaultTimeout(10000);
    page.on("pageerror", (e) => console.error(e.message));
    const shot = async (n) => {
      if (process.env.CAPTURE) {
        await page.waitForTimeout(300);
        await page.screenshot({ path: "recordings/lifecycle/" + n + ".png" });
      }
    };
    const nav = (n) =>
      page.locator("nav").getByText(n, { exact: true }).click();
    await page.goto("http://127.0.0.1:" + env.PORT + "/#" + admin);
    await nav("인스턴스");
    await page.getByRole("button", { name: "Edge", exact: true }).click();
    await shot("approval");
    await page.getByRole("button", { name: "장치 승인", exact: true }).click();
    await page.click("[data-confirm]");
    let d = await until(remote.id, ready);
    const act = (d, action, extra = {}, code = 200, key = admin) =>
      call(
        "lifecycle",
        { team: d.team, id: d.id, expected: d.generation, action, ...extra },
        code,
        key,
      );
    const viewer = await call("invite", {
      team: d.team,
      name: "reader",
      role: "viewer",
    });
    await act(d, "recovery", { limit: 1 }, 403, viewer.secret);
    await act(d, "recovery", { limit: 12 }, 400);
    await page.getByText("진단 JSON", { exact: true }).waitFor();
    const dl = page.waitForEvent("download");
    await page.getByText("진단 JSON", { exact: true }).click();
    await page.click("[data-confirm]");
    const report = JSON.parse(fs.readFileSync(await (await dl).path(), "utf8"));
    assert.ok(report.cpuThreads);
    assert.ok(!JSON.stringify(report).includes(remote.secret));
    await act(d, "recovery", { limit: 0 });
    d = await until(d.id, (d) => ready(d) && d.restartLimitApplied === 0);
    const flows = [{ id: "tab", type: "tab", label: "M9" }];
    await call("command", { id: d.id, action: "deploy", flows });
    d = await until(d.id, ready);
    await act(d, "packages", { profile: "random" });
    d = await until(d.id, (d) => ready(d) && d.activeProfile === "random");
    await act(d, "packages", { profile: "" });
    d = await until(d.id, (d) => ready(d) && d.activeProfile === "");
    process.kill(d.runtimePid, "SIGKILL");
    await until(
      d.id,
      (d) => d.status === "장애 격리" && d.failure.includes("한도") && d.restartLimitApplied===0,
    );
    await stop(agent);
    const { id } = await call("register", {
      name: "Docker",
      runtime: "docker",
      port: 41924,
    });
    d = await until(id, ready);
    await call("command", { id, action: "deploy", flows });
    d = await until(id, ready);
    await call("operations", {
      action: "runtime",
      id,
      team: d.team,
      expected: d.generation,
      size: "medium",
      network: { mode: "isolated" },
    });
    d = await until(id, (d) => ready(d) && d.runtimeSize === "medium");
    await nav("인프라 운영");
    await page.locator("select[name=size]").waitFor();
    await page.waitForFunction(
      () => document.querySelector("select[name=size]")?.value === "medium",
    );
    await until(id, (d) => d.runtimeStats?.pids > 0);
    await page.waitForTimeout(2300);
    await shot("runtime");
    const container = () =>
      docker(
        "ps",
        "--filter",
        "label=io.flowplatform.owner",
        "--format",
        "{{.Names}}",
      )
        .split("\n")
        .find((n) =>
          fs
            .readdirSync(env.STATE)
            .some(
              (dir) =>
                n ===
                "fp-red-" + hash(path.resolve(env.STATE, dir)).slice(0, 24),
            ),
        );
    const name = container();
    const info = JSON.parse(docker("inspect", name))[0];
    assert.equal(info.HostConfig.NanoCpus, 1e9);
    assert.equal(info.HostConfig.Memory, 1024 ** 3);
    docker("exec", name, "touch", "/data/marker");
    await act(d, "backup", { volume: true }, 409);
    await call("command", { id, action: "stop" });
    d = await until(
      id,
      (d) => d.applied === d.generation && d.status === "중지됨",
    );
    const { id: backup } = await act(d, "backup", { volume: true });
    volumes.add("fp-data-" + backup);
    await page.getByText("복구 및 백업", { exact: true }).click();
    await page.getByLabel("관리 인스턴스").selectOption(id);
    await page
      .getByText(/구성 \+ 볼륨/)
      .first()
      .click();
    await shot("backup");
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    const { id: clone } = await act(d, "clone", {
      backup,
      name: "copy",
      port: 41925,
    });
    const c = await until(clone, ready);
    assert.equal(c.network.mode, "isolated");
    const cloneName = container();
    docker("exec", cloneName, "test", "-f", "/data/marker");
    docker("exec", cloneName, "rm", "/data/marker");
    await act(d, "recover", { backup });
    d = await until(id, ready);
    docker("exec", name, "test", "-f", "/data/marker");
    assert.notEqual(d.volumeId, c.volumeId);
    await act(d, "remove-backup", { backup });
    assert.throws(() => docker("volume", "inspect", "fp-data-" + backup));
  },
);
