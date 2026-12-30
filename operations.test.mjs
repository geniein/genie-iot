import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { connect } from "./storage.mjs";
import { hash, token } from "./fleet.mjs";
import { testAdmin } from "./test-admin.mjs";

test(
  "M6 관리자 접속권·키 교체, 조회자 보호, 장치 500대 증분 동기화",
  { timeout: 60000 },
  async (t) => {
    const env = {
      ...process.env,
      STATE: fs.mkdtempSync(".state-test-"),
      PORT: "43111",
    };
    const base = "http://127.0.0.1:43111/";
    let admin = token(),
      server,
      browser;
    const secret = token(),
      privateValue = token(),
      flows = [{ id: "a", type: "tab", label: "check" }];
    const keys = Array.from({ length: 500 }, (_, i) => (i ? token() : secret));
    const devices = Array.from({ length: 500 }, (_, i) => ({
      id: "d" + i,
      key: hash(keys[i]),
      name: "Agent " + i,
      env: { FLOW_KEY: privateValue },
      versions: [{ flows, env: { FLOW_KEY: privateValue } }],
      generation: 2,
      running: true,
    }));
    fs.writeFileSync(
      env.STATE + "/db.json",
      JSON.stringify({ admin, devices }),
    );
    async function start() {
      server = spawn(process.execPath, ["server.mjs"], {
        env,
        stdio: ["ignore", "pipe", "inherit"],
      });
      return testAdmin(server, env);
    }
    async function stop() {
      if (server?.exitCode === null) {
        server.kill();
        await once(server, "exit");
      }
    }
    t.after(async () => {
      await browser?.close();
      await stop();
      const sql = await connect();
      await sql.query(
        "DROP SCHEMA IF EXISTS flow_" +
          hash(path.resolve(env.STATE)).slice(0, 20) +
          " CASCADE",
      );
      await sql.end();
      fs.rmSync(env.STATE, { recursive: true, force: true });
    });
    assert.equal(await start(), admin);
    async function post(route, data = {}, key = admin, code = 200) {
      const r = await fetch(base + route, {
        method: "POST",
        headers: { authorization: "Bearer " + key },
        body: JSON.stringify(data),
      });
      assert.equal(r.status, code, route);
      if (route === "overview" && code === 200 && !data.revision)
        assert.equal(r.headers.get("content-encoding"), "gzip");
      return r.json();
    }
    assert.equal((await (await fetch(base + "ready")).json()).ready, true);
    const { ticket } = await post("admin-ticket");
    browser = await chromium.launch({ channel: "chrome" });
    const page = await browser.newPage();
    await page.goto(base + "#ticket=" + ticket);
    await page.locator("nav").getByText("모니터링").click();
    await page.getByText("1–25 / 500대").waitFor();
    await page.locator(".monitor-pages").getByText("다음").click();
    await page.getByText("26–50 / 500대").waitFor();
    await page.getByLabel("관제 장치 검색").fill("Agent 499");
    await page.getByText("1–1 / 1대").waitFor();
    await page.locator("nav").getByText("팀 관리").click();
    assert.equal(page.url(), base);
    const session = await page.evaluate(() => sessionStorage.getItem("key"));
    assert.ok(session && session !== admin);
    await post("exchange", { ticket }, "", 401);
    await post("admin-ticket", {}, session, 403);
    await post("snapshot", { id: "d0", name: "test", flows, includeEnv: true });
    const viewer = (
      await post("invite", { name: "조회자", role: "viewer", team: "기본 팀" })
    ).secret;
    await post("rotate-admin", {}, viewer, 403);
    const full = await post("overview", {}, session);
    assert.equal(full.devices.length, 500);
    const since = { revision: full.revision, cursor: full.cursor };
    assert.equal((await post("overview", since)).updates.length, 0);
    await post(
      "sync",
      {
        report: {
          status: "실행 중",
          generation: 2,
          current: 1,
          logs: [privateValue],
        },
      },
      secret,
    );
    const delta = await post("overview", since);
    assert.deepEqual(
      delta.updates.map((x) => x.id),
      ["d0"],
    );
    t.diagnostic(
      "JSON bytes full=" +
        Buffer.byteLength(JSON.stringify(full)) +
        " changed=" +
        Buffer.byteLength(JSON.stringify(delta)),
    );
    for (const route of ["devices", "overview"])
      assert.ok(
        !JSON.stringify(await post(route, { focus: "d0" }, viewer)).includes(
          privateValue,
        ),
      );
    const before = Date.now();
    for (let i = 0; i < 500; i += 25)
      await Promise.all(
        keys.slice(i, i + 25).map((key) =>
          post(
            "sync",
            {
              report: {
                status: "실행 중",
                generation: 2,
                current: 1,
                cpu: 15,
                total: 1024,
                memory: 512,
              },
            },
            key,
          ),
        ),
      );
    const burst = await post("overview", {
      revision: full.revision,
      cursor: delta.cursor,
    });
    assert.equal(burst.updates.length, 500);
    t.diagnostic(
      "500 HTTP reports, 25 concurrent, elapsed ms=" + (Date.now() - before),
    );
    const spare = await post("admin-ticket");
    await post("rotate-admin", {}, session);
    await post("exchange", spare, "", 401);
    await post("overview", {}, session, 401);
    await post("overview", {}, admin, 401);
    await browser.close();
    await stop();
    const next = await start();
    assert.ok(next !== admin);
    await post("overview", {}, next);
    await post("overview", {}, admin, 401);
  },
);
