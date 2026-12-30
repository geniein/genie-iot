import test from "node:test";
import assert from "node:assert/strict";
import { fleetAdmin } from "./fleet-admin.mjs";
function fixture() {
  const team = "A",
    app = "plant",
    group = "A1";
  const db = {
    teams: [team, "B"],
    audit: [],
    catalog: [],
    devices: ["1", "2", "3"].map((id) => ({
      id,
      team: id === "3" ? "B" : team,
      app,
      group,
      name: "line" + id,
      generation: 1,
      versions: [],
    })),
  };
  const reports = new Map(
    db.devices.map((d) => [
      d.id,
      {
        seen: Date.now(),
        applied: 1,
        managerCapable: true,
        guardCapable: true,
      },
    ]),
  );
  const run = (action, p = {}, role = "admin") =>
    fleetAdmin(
      db,
      { role, name: "admin" },
      { team, app, group, action, ...p },
      reports,
    );
  return { db, run, reports };
}
test("M77 권한, 그룹 전체 확인, 타 팀 격리 및 정책 삭제", async () => {
  const { db, run } = fixture();
  const values = {
    name: "line",
    limit: 3,
    reserveMiB: 128,
    watchdog: false,
    watchdog5xx: false,
  };
  for (const role of ["viewer", "operator"])
    await assert.rejects(run("save", values, role), { code: 403 });
  await assert.rejects(run("save", { ...values, watchdog5xx: true }));
  await assert.rejects(run("invites", { names: ["A", " A "] }), /중복/);
  await assert.rejects(
    run("invites", { names: Array(101).fill("A") }),
    /100개/,
  );
  const { id } = await run("save", values);
  await assert.rejects(run("apply", { id, expected: { 1: 1 } }));
  const expected = { 1: 1, 2: 1 };
  db.devices[1].deployLocked = true;
  await assert.rejects(run("apply", { id, expected }));
  assert.equal(db.devices[0].generation, 1);
  db.devices[1].deployLocked = false;
  assert.equal((await run("apply", { id, expected })).count, 2);
  assert.deepEqual(
    db.devices.map((d) => d.generation),
    [2, 2, 1],
  );
  await run("delete", { id });
  assert.equal(db.catalog.length, 0);
  assert.equal(db.devices[0].reserveMiB, 128);
});
test("M78 만료, 폐기, 오프라인, 중복 갱신 요청 차단", async () => {
  const { db, run, reports } = fixture();
  const d = db.devices[0],
    p = { id: d.id, fingerprint: "test" };
  d.identity = { fingerprint: p.fingerprint, expires: Date.now() - 1 };
  const r = reports.get(d.id);
  r.autoRenew = true;
  await assert.rejects(run("renew", p));
  d.identity.expires = Date.now() + 3600000;
  d.disabled = true;
  await assert.rejects(run("renew", p));
  d.disabled = false;
  r.seen -= 9000;
  await assert.rejects(run("renew", p));
  r.seen = Date.now();
  await run("renew", p);
  await assert.rejects(run("renew", p));
});
