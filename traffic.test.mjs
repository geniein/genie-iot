import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { traffic } from "./traffic.mjs";
import { preflight } from "./fleet.mjs";
test("M62 비실행 검사와 경로 충돌", () => {
  const base = [
    { type: "tab", id: "t" },
    { type: "function", id: "f", func: 'throw Error("must not run")' },
  ];
  assert.equal(preflight(base).functions, 1);
  const route = { type: "http in", method: "get", url: "/a" };
  assert.throws(
    () => preflight([...base, { ...route, id: "a" }, { ...route, id: "b" }]),
    /중복/,
  );
});
test("M62 HTTP 전환, 실패 시 복귀, 접근 제한", async (t) => {
  const db = { devices: [], catalog: [], audit: [] },
    reports = new Map(),
    user = { role: "admin", name: "operator" };
  const listen = async (s) => {
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    t.after(() => s.close());
    return s.address().port;
  };
  let fail = false;
  for (const id of ["blue", "green"]) {
    const port = await listen(
      http.createServer((req, res) => {
        if (fail && id === "green") res.statusCode = 503;
        res.end(id);
      }),
    );
    db.devices.push({
      id,
      port,
      team: "a",
      app: "p",
      running: true,
      hostKey: "host",
      generation: 1,
      versions: [
        {
          healthPath: "/ok",
          flows: [{ type: "http in", method: "get", url: "/data" }],
        },
      ],
    });
    reports.set(id, {
      seen: Date.now(),
      status: "실행 중",
      applied: 1,
      current: 1,
      healthPassed: "/ok",
    });
  }
  const slot = http.createServer();
  const port = await listen(slot);
  await new Promise((r) => slot.close(r));
  const router = traffic(
    JSON.stringify({ port, path: "/data", blue: "blue", green: "green" }),
    () => db,
    reports,
  );
  router.start();
  t.after(() => router.server.close());
  const read = (path = "/data") => fetch("http://127.0.0.1:" + port + path);
  const p = { action: "switch", id: "green", expected: 1, revision: "" };
  await router.poll();
  assert.throws(() => router.change(db, user, p));
  await router.poll();
  assert.equal(await (await read()).text(), "blue");
  assert.throws(() => router.change(db, { role: "operator" }, p));
  router.change(db, user, p);
  assert.equal(await (await read()).text(), "green");
  assert.equal((await read("/editor")).status, 404);
  fail = true;
  await router.poll();
  assert.equal(await (await read()).text(), "blue");
  fail = false;
  await router.poll();
  await router.poll();
  assert.equal(await (await read()).text(), "green");
});
