import { environment } from "./seal.mjs";
export async function readRelations(sql, db) {
  const rows = async (query) => (await sql.query(query)).rows;
  db.teams = (await rows("SELECT name FROM organizations ORDER BY name")).map(
    (x) => x.name,
  );
  db.projects = await rows("SELECT * FROM projects ORDER BY team,name");
  db.users = await rows(
    'SELECT id,team,name,role,key_hash AS key,login,password_hash AS "passwordHash",project,suspended,epoch FROM members',
  );
  db.devices = (
    await rows(
      'SELECT id,team,project AS app,group_name AS "group",name,key_hash AS key,generation::int,running,env,settings FROM instances ORDER BY pos',
    )
  ).map(({ settings, ...d }) => ({
    ...settings,
    ...d,
    env: environment(d.env, "device/" + d.id, true),
    versions: [],
  }));
  const byId = new Map(db.devices.map((d) => [d.id, d]));
  for (const { instance, entries } of await rows(
    "SELECT instance,entries FROM agent_queues",
  ))
    byId.get(instance).commands = entries;
  for (const row of await rows(
    "SELECT * FROM releases ORDER BY instance,version",
  )) {
    const versions = byId.get(row.instance).versions;
    if (row.version !== versions.length + 1) throw Error("배포 이력 누락");
    if (row.metadata.env)
      row.metadata.env = environment(
        row.metadata.env,
        "release/" + row.instance + "/" + row.version,
        true,
      );
    versions.push({ ...row.metadata, flows: row.flows });
  }
}
export async function writeRelations(sql, prev, next) {
  const query = (q, args) => sql.query(q, args);
  for (const team of next.teams)
    if (!prev.teams?.includes(team))
      await query("INSERT INTO organizations VALUES($1)", [team]);
  next.projects ??= [];
  for (const d of next.devices)
    if (!next.projects.some((x) => x.team === d.team && x.name === d.app))
      next.projects.push({ team: d.team, name: d.app });
  for (const p of next.projects)
    if (!prev.projects?.some((x) => x.team === p.team && x.name === p.name))
      await query("INSERT INTO projects VALUES($1,$2)", [p.team, p.name]);
  const instances = new Map(prev.devices?.map((d) => [d.id, d]));
  const remaining = new Set(next.devices.map((d) => d.id));
  for (const id of instances.keys())
    if (!remaining.has(id))
      await query("DELETE FROM instances WHERE id=$1", [id]);
  const updates = [],
    queues = [],
    releases = [],
    outcomes = [];
  for (const device of next.devices) {
    const old = instances.get(device.id);
    const {
      commands,
      versions,
      id,
      team,
      app,
      group,
      name,
      key,
      generation,
      running,
      env,
      ...extra
    } = device;
    if (commands && commands !== old?.commands)
      queues.push({ instance: id, entries: commands });
    if (old?.versions.length) {
      const prior = old.versions.at(-1),
        now = versions[old.versions.length - 1];
      if (prior.outcome !== now.outcome) {
        const { flows, ...meta } = now;
        outcomes.push({
          instance: id,
          version: old.versions.length,
          metadata: meta.env
            ? {
                ...meta,
                env: environment(
                  meta.env,
                  "release/" + id + "/" + old.versions.length,
                ),
              }
            : meta,
        });
      }
    }
    if (
      old &&
      old.generation === generation &&
      old.key === key &&
      old.tags === device.tags &&
      old.autoBackup === device.autoBackup &&
      old.deployLocked === device.deployLocked &&
      old.upgrade === device.upgrade &&
      old.identity === device.identity &&
      old.backupPolicy === device.backupPolicy &&
      old.transfer === device.transfer &&
      old.lastTransfer === device.lastTransfer &&
      old.migration === device.migration
    )
      continue;
    updates.push({
      id,
      team,
      project: app,
      group_name: group,
      name,
      key_hash: key,
      generation,
      running,
      env: environment(env, "device/" + id),
      settings: extra,
    });
    for (let i = old?.versions.length || 0; i < versions.length; i++) {
      const { flows, ...metadata } = versions[i];
      if (metadata.env)
        metadata.env = environment(
          metadata.env,
          "release/" + id + "/" + (i + 1),
        );
      releases.push({ instance: id, version: i + 1, flows, metadata });
    }
  }
  if (updates.length) {
    const data = JSON.stringify(updates);
    await query(
      "INSERT INTO device_groups SELECT DISTINCT team,project,group_name FROM jsonb_to_recordset($1) AS x(team text, project text, group_name text) ON CONFLICT DO NOTHING",
      [data],
    );
    await query(
      `INSERT INTO instances(id,team,project,group_name,name,key_hash,generation,running,env,settings)
      SELECT id,team,project,group_name,name,key_hash,generation,running,env,settings FROM jsonb_to_recordset($1) AS x(id text,team text,project text,group_name text,name text,key_hash text,generation bigint,running boolean,env jsonb,settings jsonb)
      ON CONFLICT(id) DO UPDATE SET project=excluded.project,group_name=excluded.group_name,name=excluded.name,key_hash=excluded.key_hash,generation=excluded.generation,running=excluded.running,env=excluded.env,settings=excluded.settings`,
      [data],
    );
  }
  if (outcomes.length)
    await query(
      "UPDATE releases r SET metadata=x.metadata FROM jsonb_to_recordset($1) AS x(instance text,version int,metadata jsonb) WHERE r.instance=x.instance AND r.version=x.version",
      [JSON.stringify(outcomes)],
    );
  for (let i = 0; i < releases.length; i += 32)
    await query(
      "INSERT INTO releases SELECT * FROM jsonb_to_recordset($1) AS x(instance text,version int,flows jsonb,metadata jsonb)",
      [JSON.stringify(releases.slice(i, i + 32))],
    );
  if (queues.length)
    await query(
      "INSERT INTO agent_queues SELECT instance,entries,$2 FROM jsonb_to_recordset($1) AS x(instance text,entries jsonb) ON CONFLICT(instance) DO UPDATE SET entries=excluded.entries,updated=excluded.updated",
      [JSON.stringify(queues), Date.now()],
    );
  for (const u of prev.users || [])
    if (!next.users.some((x) => x.id === u.id))
      await query("DELETE FROM members WHERE id=$1", [u.id]);
  for (const u of next.users) {
    if (
      prev.users?.some(
        (x) => x.id === u.id && JSON.stringify(x) === JSON.stringify(u),
      )
    )
      continue;
    await query(
      "INSERT INTO members(id,team,name,role,key_hash,login,password_hash,project,suspended,epoch) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(id) DO UPDATE SET role=$4,key_hash=$5,password_hash=$7,project=$8,suspended=$9,epoch=$10,name=$3",
      [
        u.id,
        u.team,
        u.name,
        u.role,
        u.key,
        u.login,
        u.passwordHash,
        u.project,
        !!u.suspended,
        u.epoch || 0,
      ],
    );
  }
}
