import { execute, token } from "./fleet.mjs";
export async function readJobs(sql) {
  return (
    await sql.query(
      `SELECT id,team,project AS app,owner_id AS owner,actor,target_name AS name,due::float8,status,request,result,completed::float8 FROM deployment_jobs
 WHERE status='pending' OR completed > $1 ORDER BY due DESC`,
      [Date.now() - 30 * 86400000],
    )
  ).rows;
}
export async function writeJobs(sql, prev, next) {
  const prior = new Map(prev?.map((x) => [x.id, x.status]));
  for (const j of next) {
    if (prior.get(j.id) === j.status) continue;
    await sql.query(
      `INSERT INTO deployment_jobs(id,team,project,owner_id,actor,target_name,due,status,request,result,completed)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
 ON CONFLICT(id) DO UPDATE SET status=$8,request=$9,result=$10,completed=$11`,
      [
        j.id,
        j.team,
        j.app,
        j.owner,
        j.actor,
        j.name,
        j.due,
        j.status,
        j.request,
        j.result,
        j.completed,
      ],
    );
  }
}
// Flows and snapshots are immutable. Share them across transactions.
export function copyState(db) {
  return {
    ...db,
    waves: structuredClone(db.waves || []),
    catalog: structuredClone(db.catalog || []),
    campaigns: structuredClone(db.campaigns || []),
    teams: [...db.teams],
    projects: [...db.projects],
    devices: db.devices.map((d) => ({ ...d, versions: [...d.versions] })),
    users: db.users.map((u) => ({ ...u })),
    library: [...db.library],
    audit: [...db.audit],
    jobs: db.jobs.map((j) => ({ ...j })),
    pipelines: structuredClone(db.pipelines),
  };
}
export function schedule(db, user, input, reports) {
  const { id, due, group, ids, flows, profile } = input;
  if (
    !Number.isSafeInteger(due) ||
    due <= Date.now() ||
    due > Date.now() + 365 * 86400000
  )
    throw Object.assign(Error("예약은 현재부터 1년 이내로 지정하세요."), {
      code: 400,
    });
  const request = {
    id,
    action: "deploy",
    flows,
    profile,
    group,
    ids,
    healthPath: input.healthPath,
  };
  const trial = copyState(db);
  execute(trial, user, "/command", request, reports);
  const d = db.devices.find((x) => x.id === id);
  const targets = group ? ids : [id];
  request.expected = Object.fromEntries(
    db.devices
      .filter((x) => targets.includes(x.id) || x.id === id)
      .map((x) => [x.id, x.generation]),
  );
  const job = {
    id: token(),
    team: d.team,
    app: d.app,
    owner: user.id || null,
    actor: user.name,
    name: group || d.name,
    due,
    status: "pending",
    request,
  };
  db.jobs.unshift(job);
  record(db, job, "배포 예약");
  return { id: job.id };
}
function record(db, j, event, actor = j.actor) {
  db.audit.unshift({
    team: j.team,
    app: j.app,
    name: j.name,
    actor,
    event,
    time: Date.now(),
  });
}
function finish(db, j, status, result, actor) {
  Object.assign(j, { status, result, completed: Date.now(), request: null });
  record(db, j, result, actor);
}
export function cancel(db, user, id) {
  const job = db.jobs.find((x) => x.id === id);
  if (
    !job ||
    (user.role !== "admin" &&
      (user.id !== job.owner ||
        user.team !== job.team ||
        (user.project && job.app !== user.project)))
  )
    throw Object.assign(Error("접근할 수 없는 작업입니다."), { code: 403 });
  if (job.status !== "pending")
    throw Object.assign(Error("이미 처리된 예약입니다."), { code: 409 });
  finish(db, job, "cancelled", "예약 취소", user.name);
  return { ok: true };
}
export function runJob(db, id, reports) {
  const j = db.jobs.find((x) => x.id === id);
  if (!j || j.status !== "pending" || j.due > Date.now()) return false;
  const user = j.owner
    ? db.users.find((x) => x.id === j.owner && !x.suspended)
    : { role: "admin", name: j.actor };
  if (!user || user.role === "viewer") {
    finish(db, j, "blocked", "예약자 권한이 없습니다.");
    return true;
  }
  if (Date.now() - j.due > 300000) {
    finish(db, j, "blocked", "예약 시각이 5분 이상 지났습니다.");
    return true;
  }
  try {
    const { count } = execute(db, user, "/command", j.request, reports, {
      job: j.id,
      batch: j.id,
    });
    finish(db, j, "submitted", count + "대에 예약 배포 요청");
  } catch (e) {
    if (!Number.isInteger(e.code)) throw e;
    finish(db, j, "blocked", e.message);
  }
  return true;
}
