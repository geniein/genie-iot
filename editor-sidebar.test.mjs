import test from "node:test";
import assert from "node:assert/strict";
import { sidebar } from "./editor-sidebar.mjs";
function fixture() {
  const user = {
    name: "operator",
    role: "operator",
    team: "team",
    project: "app",
  };
  const flows = [{ id: "main", type: "tab", label: "before" }];
  const d = {
    team: "team",
    app: "app",
    id: "abc",
    name: "Edge",
    editorHash: "editor-secret",
    key: "device-secret",
    generation: 3,
    env: { FLOW_PW: "p@s$[abc]" },
    versions: [
      { flows },
      {
        flows: [
          { ...flows[0], label: "after" },
          { id: "f", type: "function" },
        ],
      },
    ],
    commands: [],
  };
  const db = {
    devices: [d],
    audit: [],
    library: [
      { id: "wrong", team: "team", app: "other", flows },
      { id: "other", team: "other", app: "app", flows },
      { id: "shared", app: "app", team: "team", flows },
    ],
  };
  const report = {
    seen: Date.now(),
    current: 1,
    applied: 3,
    logs: ["test p@s$[abc]"],
  };
  const reports = new Map([[d.id, report]]);
  const run = (action, body = {}) =>
    sidebar(db, user, d.id, { action, ...body }, reports, 3100);
  return { d, user, run, db, report, flows };
}
test("Sidebar restricts credentials, team, project, device and role", () => {
  const { run, user, d } = fixture();
  const data = run("list");
  assert.deepEqual(
    data.library.map((x) => x.snapshot),
    ["shared"],
  );
  assert.deepEqual(data.logs, ["test ••••"]);
  assert.deepEqual(data.env, ["FLOW_PW"]);
  assert.doesNotMatch(JSON.stringify(data), /secret|before|after/);
  for (const snapshot of ["other", "wrong"])
    for (const action of ["compare", "restore"])
      assert.throws(() => run(action, { snapshot, expected: 3 }), {
        code: 404,
      });
  d.hostKey = "host";
  assert.throws(() => run("list"), { code: 403 });
  delete d.hostKey;
  user.role = "viewer";
  assert.throws(() => run("list"), { code: 403 });
  user.role = "admin";
  d.editorHash = null;
  assert.throws(() => run("list"), { code: 403 });
});
test("Sidebar compares versions, removes credentials, and guards restore", () => {
  const { run, db, d, flows, report } = fixture();
  const { changes } = run("compare", { version: 2, from: 1 });
  assert.deepEqual(
    changes.map((x) => x.kind),
    ["변경", "추가"],
  );
  const { id } = run("save", {
    name: "draft",
    expected: 3,
    flows: [{ ...flows[0], credentials: { password: "test" } }],
  });
  assert.deepEqual(db.library[0].flows, flows);
  const restore = () => run("restore", { snapshot: id, expected: 3 });
  assert.throws(() => run("restore", { snapshot: id, expected: 2 }), {
    code: 409,
  });
  d.deployLocked = true;
  assert.throws(restore, { code: 409 });
  d.deployLocked = false;
  report.applied = 2;
  assert.throws(restore, { code: 409 });
  report.applied = 3;
  restore();
  assert.equal(d.generation, 4);
  assert.deepEqual(d.versions.at(-1).flows, flows);
  assert.throws(restore, { code: 409 });
});

test("Collapsed sidebar returns only the connection flag, including stale reports", () => {
  const { run, report, user } = fixture();
  assert.deepEqual(run("connection"), { online: true });
  report.seen = Date.now() - 9000;
  assert.deepEqual(run("connection"), { online: false });
  user.role = "viewer";
  assert.throws(() => run("connection"), { code: 403 });
});
