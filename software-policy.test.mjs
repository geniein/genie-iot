import test from "node:test";
import assert from "node:assert/strict";
import { command, sync } from "./software.mjs";
test("승인과 첫 장치 실행 확인 전에는 다음 장치 배포를 보류", () => {
  const pkg = {
    team: "A",
    kind: "software",
    id: "pkg",
    app: "demo",
    runtime: "node",
    version: "1.0.0",
    payload: '{"sha256":"hash"}',
    arch: "arm64",
    uploader: "one",
  };
  const db = {
    teams: ["A"],
    devices: ["a", "b"].map((id) => ({
      id,
      name: id,
      team: "A",
      group: "edge",
    })),
    catalog: [pkg],
    audit: [],
  };
  const [a, b] = db.devices;
  const run = (action, id = "pkg", user = { role: "admin", id: "two" }) =>
    command(db, user, { team: "A", action, id, group: "edge" });
  const beat = (d, reports = []) =>
    sync(db, d, { entries: { reports, arch: "arm64", allowed: ["demo/node"] } })
      .result.desired[0];
  beat(a);
  beat(b);
  assert.throws(() => run("list", "pkg", { role: "viewer" }));
  assert.throws(() => run("deploy"));
  assert.throws(() => run("approve", "pkg", { role: "admin", id: "one" }));
  run("approve");
  run("deploy");
  const first = beat(a);
  assert.equal(first.target, "pkg");
  assert.equal(beat(b).hold, true);
  assert.throws(() => sync(db, b, { job: "pkg" }));
  beat(a, [{ revision: first.revision, status: "failed" }]);
  assert.equal(beat(b).hold, true);
  run("deploy");
  beat(a, [{ revision: first.revision, status: "running" }]);
  assert.equal(beat(b).hold, true);
  beat(a, [{ revision: beat(a).revision, status: "running" }]);
  assert.equal(beat(b).target, "pkg");
});
