import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { digest, verifyRelease } from "./agent/software-package.mjs";
import { sweep } from "./agent/delivery.mjs";
import { command, sync } from "./software.mjs";
test("전송 취소 시 현재 정상 버전 유지 및 이전 요청 무효화", () => {
  const d = { id: "Device47", team: "A" },
    plan = {
      app: "demo",
      team: "A",
      device: d.id,
      id: "plan",
      revision: "old",
      kind: "software-plan",
      target: "new",
      current: "stable",
      running: true,
      status: "pending",
    };
  const db = {
    teams: ["A"],
    devices: [d],
    audit: [],
    catalog: [
      plan,
      ...["new", "stable"].map((id) => ({
        id,
        kind: "software",
        team: "A",
        approved: true,
        approval: "test",
        payload: "{}",
      })),
    ],
  };
  const beat = () =>
    sync(db, d, {
      entries: {
        allowed: [],
        reports: [],
        arch: "arm64",
        transferControl: true,
      },
    }).result.desired[0];
  const send = (action) =>
    command(
      db,
      { role: "admin" },
      { id: plan.id, revision: "old", action, team: "A" },
    );
  beat();
  send("pause-transfer");
  assert.ok(beat().paused);
  send("cancel-transfer");
  assert.equal(beat().target, "stable");
  assert.throws(() => send("resume-transfer"));
});
test("미완료 전송 캐시의 보존 기간과 활성 전송 보호", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sweep-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ["keep", "stale", "other"])
    fs.mkdirSync(path.join(root, name));
  sweep(root, new Set(["keep"]), /^(keep|stale)$/, Date.now() + 8 * 86400000);
  assert.deepEqual(fs.readdirSync(root).sort(), ["keep", "other"]);
});
test(
  "네트워크 단절 부팅, 프로세스 복구, 상태 재동기화와 권한 회수",
  {
    timeout: 60000,
    skip: process.platform === "win32" || process.getuid?.() === 0,
  },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "autonomy-"));
    const server = http.createServer();
    let worker,
      checks = 0;
    const health = http.createServer((req, res) => {
      if (req.url === "/ready") checks++;
      res.writeHead(req.url === "/ready" ? 200 : 404);
      res.end();
    });
    health.listen(0, "127.0.0.1");
    await once(health, "listening");
    t.after(() => health.close());
    t.after(async () => {
      if (worker?.exitCode === null && !worker.signalCode) {
        worker.stdin.end();
        await once(worker, "exit");
      }
      server.close();
      fs.rmSync(root, { recursive: true, force: true });
    });
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const pem = publicKey.export({ type: "spki", format: "pem" });
    fs.writeFileSync(
      root + "/fixture.c",
      '#include <stdio.h>\n#include <stdlib.h>\n#include <unistd.h>\nint main(){chdir(getenv("APP_DATA_DIR"));FILE* f=fopen("boots","a");fprintf(f,"%d\\n",getpid());fclose(f);puts("local-ready");fflush(stdout);if(!fork()){sleep(90);return 0;}sleep(90);}',
    );
    execFileSync("cc", [root + "/fixture.c", "-o", root + "/demo"]);
    const data = fs.readFileSync(root + "/demo");
    const manifest = {
      format: "flow-release-v2",
      app: "demo",
      version: "1.0.0",
      platform: process.platform,
      arch: process.arch,
      runtime: "host",
      entry: "demo",
      size: data.length,
      files: [{ name: "demo", size: data.length }],
      sha256: digest(data),
      chunks: [digest(data)],
    };
    const bundle = {
      manifest,
      signature: sign(
        null,
        Buffer.from(JSON.stringify(manifest)),
        privateKey,
      ).toString("base64"),
    };
    const approval = verifyRelease(bundle, pem);
    const plan = {
      ...manifest,
      approval,
      revision: "1",
      running: true,
      target: "test",
    };
    fs.mkdirSync(root + "/transfer/" + approval, { recursive: true });
    fs.writeFileSync(root + "/transfer/" + approval + "/0", data);
    fs.writeFileSync(
      root + "/app-stable.json",
      JSON.stringify({ owner: digest("fixture"), apps: [{ plan, bundle }] }),
    );
    fs.writeFileSync(
      root + "/policy",
      JSON.stringify({
        publicKey: pem,
        apps: {
          demo: {
            runtime: "host",
            healthPort: health.address().port,
            healthPath: "/ready",
            offlineStart: true,
            approvals: [approval],
          },
        },
      }),
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = server.address().port;
    await new Promise((resolve) => server.close(resolve));
    worker = spawn(
      "agent/target/debug/flow-agent",
      ["--software", root + "/policy", root + "/device.pem"],
      {
        env: {
          PATH: process.env.PATH,
          DEVICE_TOKEN: "fixture",
          PORT: String(port),
        },
        stdio: ["pipe", "ignore", "inherit"],
      },
    );
    const boots = root + "/app-data/demo/boots";
    async function until(fn) {
      for (let i = 0; i < 200; i++) {
        if (fn()) return;
        await wait(100);
      }
      throw Error("timeout " + String(fn));
    }
    const pids = () =>
      fs.existsSync(boots)
        ? fs.readFileSync(boots, "utf8").trim().split("\n").map(Number)
        : [];
    await until(() => pids().length === 1);
    process.kill(pids()[0], "SIGTERM");
    await until(() => pids().length === 2);
    assert.throws(() => process.kill(-pids()[0], 0));
    await until(
      () =>
        JSON.parse(fs.readFileSync(root + "/app-status.json")).rows[0]
          ?.status === "running",
    );
    assert.ok(checks > 0);
    let synced = false;
    server.on("request", (req, res) => {
      let raw = "";
      req.on("data", (b) => (raw += b));
      req.on("end", () => {
        const { entries } = JSON.parse(raw);
        synced =
          !!entries?.reports?.some(
            (r) =>
              r.status === "running" &&
              r.logs.includes("local-ready") &&
              r.events?.some((x) => x.includes("local-ready")),
          ) || synced;
        res.writeHead(403);
        res.end();
      });
    });
    server.listen(port, "127.0.0.1");
    await until(
      () =>
        synced &&
        JSON.parse(fs.readFileSync(root + "/app-stable.json")).apps.length ===
          0,
    );
    assert.throws(() => process.kill(-pids()[1], 0));
  },
);

test(
  "상태 검사 3회 실패한 새 버전 종료와 이전 정상 버전 복원",
  {
    skip: process.platform === "win32" || process.getuid?.() === 0,
    timeout: 30000,
  },
  async (t) => {
    const { hostManager } = await import("./agent/native.mjs");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "restore-"));
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const pem = publicKey.export({ type: "spki", format: "pem" });
    const health = http.createServer((req, res) => {
      res.writeHead(fs.existsSync(root + "/app-data/demo/bad") ? 503 : 200);
      res.end();
    });
    health.listen(0, "127.0.0.1");
    await once(health, "listening");
    const rule = {
      runtime: "host",
      approvals: [],
      healthPort: health.address().port,
      restartLimit: 0,
    };
    const store = new Map();
    const manager = hostManager(
      { publicKey: pem, apps: { demo: rule } },
      root,
      async (id, i) =>
        i == null ? store.get(id).bundle : { data: store.get(id).data },
    );
    t.after(async () => {
      await manager.cleanup();
      health.close();
      fs.rmSync(root, { recursive: true, force: true });
    });
    function release(version, operation) {
      fs.writeFileSync(
        root + "/fixture.c",
        '#include <stdio.h>\n#include <stdlib.h>\n#include <unistd.h>\nint main(){chdir(getenv("APP_DATA_DIR"));' +
          operation +
          ';puts("version-' +
          version +
          '");fflush(stdout);sleep(45);}',
      );
      execFileSync("cc", [root + "/fixture.c", "-o", root + "/fixture"]);
      const bytes = fs.readFileSync(root + "/fixture");
      const manifest = {
        format: "flow-release-v2",
        app: "demo",
        version,
        platform: process.platform,
        arch: process.arch,
        runtime: "host",
        entry: "demo",
        size: bytes.length,
        files: [{ name: "demo", size: bytes.length }],
        sha256: digest(bytes),
        chunks: [digest(bytes)],
      };
      const bundle = {
        manifest,
        signature: sign(
          null,
          Buffer.from(JSON.stringify(manifest)),
          privateKey,
        ).toString("base64"),
      };
      const approval = verifyRelease(bundle, pem);
      store.set(version, { bundle, data: bytes.toString("base64") });
      rule.approvals.push(approval);
      return {
        ...manifest,
        approval,
        revision: version,
        target: version,
        running: true,
      };
    }
    const good = release("1.0.0", 'unlink("bad")'),
      bad = release("2.0.0", 'fclose(fopen("bad","w"))');
    assert.equal((await manager.apply(good)).status, "recovering");
    await wait(5100);
    assert.equal((await manager.apply(good)).status, "running");
    assert.equal((await manager.apply(bad)).status, "recovering");
    await wait(5100);
    for (let i = 1; i <= 2; i++)
      assert.equal((await manager.apply(bad)).status, "recovering");
    const failure = await manager.apply(bad);
    assert.equal(failure.status, "failed");
    assert.match(failure.logs, /이전 버전 재시작/);
    await wait(300);
    assert.ok(!fs.existsSync(root + "/app-data/demo/bad"));
  },
);
