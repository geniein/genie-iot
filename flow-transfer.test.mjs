import test from "node:test";
import assert from "node:assert/strict";
import { execute } from "./fleet.mjs";

test("M48 다른 팀, 배포 잠금, 상태 검사 실패와 오래된 요청을 차단한다", () => {
  const version = {
    flows: [
      { id: "tab", type: "tab" },
      { id: "web", type: "http in", method: "get", url: "/ok", z: "tab" },
    ],
    profile: "",
    generation: 1,
    healthPath: "/ok",
  };
  const devices = ["src", "dst"].map((id) => ({
    id,
    name: id,
    app: "demo",
    team: "A",
    generation: 1,
    versions: [structuredClone(version)],
    env: { APP_SITE: id },
    commands: [],
    running: true,
  }));
  const [src, dst] = devices;
  const db = { devices, audit: [] };
  const r = new Map(
    devices.map((d) => [
      d.id,
      {
        seen: Date.now(),
        applied: 1,
        status: "실행 중",
        current: 1,
        healthPassed: "/ok",
      },
    ]),
  );
  const send = (body) =>
    execute(db, { role: "admin", name: "test" }, "/command", body, r);
  const copy = {
    id: "dst",
    cloneFrom: "src",
    action: "deploy",
    version: 1,
    expected: { src: 1, dst: 1 },
  };
  dst.team = "B";
  assert.throws(() => send(copy), /같은 팀/);
  dst.team = "A";
  dst.deployLocked = true;
  assert.throws(() => send(copy), /잠금/);
  dst.deployLocked = false;
  send(copy);
  assert.equal(dst.versions[1].env.APP_SITE, "dst");
  assert.throws(() => send(copy), /변경/);
  const stop = {
    id: "src",
    cutoverTo: "dst",
    action: "stop",
    expected: { src: 1, dst: 2 },
  };
  assert.throws(() => send(stop), /상태 검사/);
  Object.assign(r.get("dst"), { applied: 2, current: 2, healthPassed: "" });
  assert.throws(() => send(stop), /상태 검사/);
  assert.ok(src.running);
  r.get("dst").healthPassed = "/ok";
  send(stop);
  assert.equal(src.running, false);
});
