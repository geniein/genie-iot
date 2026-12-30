import { apiKey } from "./platform-ops.mjs";
import { execute } from "./fleet.mjs";
import { copyState } from "./jobs.mjs";
import { receipt } from "./command-queue.mjs";
import { effectiveChannels } from "./dispatch.mjs";
const check = (ok, code, message) => {
  if (!ok) throw Object.assign(Error(message), { code });
};
export async function submit(
  store,
  reports,
  channels,
  commit,
  auth,
  id,
  input,
) {
  const { db, sql } = store;
  const key = apiKey(db, auth);
  const { action, generation, requestId, snapshot } = input;
  const deploy = action === "deploy";
  check(
    ["start", "stop", "restart", "deploy"].includes(action) &&
      Number.isSafeInteger(generation) &&
      typeof requestId === "string" &&
      (!deploy || typeof snapshot === "string") &&
      Object.keys(input).every(
        (k) =>
          ["action", "generation", "requestId"].includes(k) ||
          (deploy && k === "snapshot"),
      ),
    400,
    "명령 형식을 확인하세요.",
  );
  check(
    key.app && (deploy ? key.deploy : key.control) === true,
    403,
    "API 키 권한이 없습니다.",
  );
  const d = db.devices.find(
    (x) => x.id === id && x.team === key.team && x.app === key.app,
  );
  check(d, 404, "장치를 찾을 수 없습니다.");
  const user = {
    role: "operator",
    id: key.id,
    name: "API · " + key.name + " · " + key.id.slice(-8),
    team: key.team,
    project: key.app,
  };
  const rec = await receipt(sql, user, "/api/v1/commands", { ...input, id });
  if (rec.cached) return rec.cached;
  check(
    !d.pendingApproval &&
      !d.monitorOnly &&
      !d.editorHash &&
      !d.transfer &&
      !d.runtimeChange?.pending,
    409,
    "장치가 명령을 받을 수 없습니다.",
  );
  const cmd = { id, action, expected: { [id]: generation } };
  if (deploy) {
    const v = db.library.find(
      (x) => x.id === snapshot && x.team === d.team && x.app === d.app,
    );
    check(v, 404, "프로젝트 스냅샷을 찾을 수 없습니다.");
    Object.assign(cmd, {
      flows: v.flows,
      profile: v.profile,
      healthPath: v.healthPath,
    });
  }
  const next = copyState(db);
  const { batch } = execute(
    next,
    user,
    "/command",
    cmd,
    reports,
    deploy ? { snapshot } : {},
  );
  const result = { batch, id, action, generation: generation + 1, requestId };
  const event = {
    ...result,
    kind: "command.accepted",
    team: d.team,
    project: d.app,
    opened: Date.now(),
  };
  await commit(next, null, null, async () => {
    await rec.save(result);
    for (const c of effectiveChannels(channels, db))
      if (eligible(c, event))
        await sql.query(
          "INSERT INTO command_hooks(batch,channel,event,due) VALUES($1,$2,$3,$4)",
          [batch, c.id, event, event.opened],
        );
  });
  return result;
}
const eligible = (c, event) =>
  c.type === "webhook" &&
  c.commands === true &&
  c.team === event.team &&
  (!c.project || c.project === event.project) &&
  !(c.until > Date.now());
export async function hookJobs(sql, channels) {
  const jobs = [];
  for (const c of channels) {
    if (c.type !== "webhook" || c.commands !== true || c.until > Date.now())
      continue;
    const rows = (
      await sql.query(
        "SELECT event FROM command_hooks WHERE channel=$1 AND attempts<4 AND due<=$2 AND event->>'team'=$3 AND ($4='' OR event->>'project'=$4) ORDER BY due LIMIT 4",
        [c.id, Date.now(), c.team, c.project || ""],
      )
    ).rows;
    for (const { event } of rows)
      if (eligible(c, event)) jobs.push({ c, event, hook: true });
  }
  return jobs;
}
export function recordHook(sql, job, ok) {
  return sql.query(
    ok
      ? "DELETE FROM command_hooks WHERE batch=$1 AND channel=$2"
      : "UPDATE command_hooks SET attempts=attempts+1,due=$3::bigint+3000*(1<<attempts) WHERE batch=$1 AND channel=$2",
    ok ? [job.event.batch, job.c.id] : [job.event.batch, job.c.id, Date.now()],
  );
}
