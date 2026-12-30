import test from "node:test";
import assert from "node:assert/strict";
import { inventory, update } from "./updates.mjs";
import { advance } from "./operations.mjs";
import { sync } from "./software.mjs";
import { copyState } from "./jobs.mjs";
const user = { role: "admin", name: "관리자" },
  team = "plant";
function fixture() {
  const devices = ["a", "b", "c"].map((id) => ({
    id,
    name: id,
    group: "g",
    team,
    app: "line",
    generation: 1,
    versions: [],
  }));
  const reports = new Map(
    devices.map((d) => [
      d.id,
      {
        seen: Date.now(),
        agent: "0.19.0",
        targetPlatform: "linux",
        targetArch: "arm64",
        managedUpdates: true,
        applied: 1,
      },
    ]),
  );
  const db = {
    teams: [team],
    devices,
    users: [],
    projects: [],
    library: [],
    audit: [],
    jobs: [],
    pipelines: [],
    campaigns: [],
    catalog: [
      {
        id: "stable",
        kind: "release",
        team,
        approved: true,
        channel: "stable",
        platform: "linux",
        arch: "arm64",
        version: "0.20.0",
        expires: Date.now() + 86400000,
      },
    ],
  };
  return { db, reports };
}
test("M68 권한, 팀, 세대, 릴리스 철회 및 캠페인 대상 재검증", async () => {
  const { db, reports } = fixture();
  const read = () =>
    inventory(db, user, team, reports).filter((x) => x.eligible);
  for (const role of ["operator", "viewer"])
    assert.throws(() => inventory(db, { role }, team, reports));
  assert.throws(() => inventory(db, user, "other", reports));
  const targets = read().slice(1),
    apply = () => update(db, user, { team, targets }, reports);
  assert.equal(targets.length, 2);
  db.devices[2].generation++;
  await assert.rejects(apply);
  db.devices[2].generation--;
  db.catalog[0].revoked = true;
  await assert.rejects(apply);
  db.catalog[0].revoked = false;
  await apply();
  assert.equal(read().length, 1);
  await assert.rejects(apply);
  advance(db, reports);
  assert.deepEqual(
    db.devices.map((d) => !!d.upgrade),
    [false, true, false],
  );
  db.devices[1].upgrade.result = "rollback";
  advance(db, reports);
  assert.equal(db.campaigns[0].status, "blocked");
  assert.equal(db.devices[2].upgrade, undefined);
});
test("M68 실행 프로그램 선행 장치 실패 시 나머지 배포 보류", async () => {
  const { db, reports } = fixture();
  for (const version of ["1.0.0", "1.1.0"])
    db.catalog.push({
      id: version,
      version,
      team,
      kind: "software",
      app: "pump",
      runtime: "node",
      arch: "arm64",
      approved: true,
      payload: '{"size":1}',
    });
  for (const d of db.devices) {
    db.catalog.push({
      team,
      kind: "software-plan",
      id: d.id,
      device: d.id,
      app: "pump",
      current: "1.0.0",
      target: "1.0.0",
      running: true,
      status: "running",
      revision: "old",
    });
    sync(db, d, {
      entries: { arch: "arm64", allowed: ["pump/node"], reports: [] },
    });
  }
  const targets = inventory(db, user, team, reports).filter(
    (x) => x.kind === "software",
  );
  const next = copyState(db);
  await update(next, user, { team, targets }, reports);
  const plans = next.catalog.filter((x) => x.kind === "software-plan");
  assert.deepEqual(
    plans.map((x) => x.waiting),
    [false, true, true],
  );
  plans[0].status = "failed";
  sync(next, next.devices[1], {
    entries: { arch: "arm64", allowed: ["pump/node"], reports: [] },
  });
  assert.equal(plans[1].waiting, true);
  assert.equal(db.catalog.at(-1).target, "1.0.0");
});
test("M68 예약 후 배포 세대가 바뀌면 Agent 교체 보류", async () => {
  const { db, reports } = fixture();
  const targets = inventory(db, user, team, reports).filter((x) => x.eligible);
  await update(db, user, { team, targets }, reports);
  const device = db.devices[0];
  reports.get(device.id).applied = ++device.generation;
  advance(db, reports);
  assert.equal(db.campaigns[0].status, "blocked");
  assert.ok(db.devices.every((d) => !d.upgrade));
});
test("M71 교체 성공 후 응답 지연 시 중단하고 재설치 없이 재검증", async () => {
  const { db, reports } = fixture();
  const targets = inventory(db, user, team, reports).filter((x) => x.eligible);
  const { id } = await update(db, user, { team, targets }, reports);
  const now = Date.now();
  advance(db, reports, now);
  const job = db.devices[0].upgrade;
  job.result = "success";
  advance(db, reports, now);
  advance(db, reports, now + 299999);
  const c = db.campaigns[0];
  assert.notEqual(c.status, "blocked");
  advance(db, reports, now + 300000);
  assert.equal(c.status, "blocked");
  assert.equal(db.devices[1].upgrade, undefined);
  const { operation } = await import("./operations.mjs");
  await operation(db, user, { team, id, action: "resume" }, reports);
  Object.assign(reports.get("a"), { agent: c.version, seen: now + 300001 });
  advance(db, reports, now + 300001);
  assert.equal(c.targets[0].done, now + 300001);
  assert.equal(db.devices[0].upgrade.id, job.id);
});
