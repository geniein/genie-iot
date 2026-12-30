import { environment } from "./seal.mjs";
import { readJobs, writeJobs } from "./jobs.mjs";
import { readRelations, writeRelations } from "./relations.mjs";
import pg from "pg";
import fs from "node:fs";
import path from "node:path";
import { token, migrate, hash } from "./fleet.mjs";
if (fs.existsSync(".env")) process.loadEnvFile();
const dir = process.env.STATE || ".state";
export const schema = process.env.STATE
  ? "flow_" + hash(path.resolve(dir)).slice(0, 20)
  : "flow_main";
export async function connect() {
  const client = new pg.Client(
    process.env.DATABASE_URL || {
      host: "127.0.0.1",
      port: 55432,
      user: "flow",
      database: "flow",
      password: process.env.POSTGRES_PASSWORD,
    },
  );
  await client.connect();
  return client;
}
const tables = [
  "access_requests",
  "instance_hosts",
  "library",
  "audit",
  "pipelines",
  "catalog",
  "campaigns",
  "waves",
];
// Keep closed intervals even after the device has been deleted.
function licenses(db){
  const hosts=new Map((db.instance_hosts||[]).map(h=>[h.id,h]));
  const active=new Map();
  for(const d of db.devices||[]){
    if(d.hostKey || d.pendingApproval || d.disabled)continue;
    const h=hosts.get(d.instanceHost);
    const id=h?.id||d.id;
    active.set(id,{id,team:d.team,name:h?.name||d.name});
  }
  return active;
}
async function meterAgents(sql, previous, devices) {
  const before=licenses(previous), after=licenses(devices);
  const changed=(a,b)=>a.team!==b?.team || a.name!==b?.name;
  const end=[...before.values()].filter(d=>changed(d,after.get(d.id))).map(d=>d.id);
  const start=[...after.values()].filter(d=>changed(d,before.get(d.id)));
  if(end.length) await sql.query("UPDATE agent_usage SET ended=now() WHERE ended IS NULL AND id=ANY($1)",[end]);
  if(start.length) await sql.query(`
    INSERT INTO agent_usage(id,team,name)
    SELECT id,team,name FROM jsonb_to_recordset($1) AS d(id text,team text,name text)
    ON CONFLICT DO NOTHING`,[JSON.stringify(start)]);
}

export async function initialize() {
  const sql = await connect();
  if (process.env.FLOW_STANDBY === "1") {
    sql.on("error", () => process.exit(1));
    await sql.query("SELECT pg_advisory_lock(hashtext($1))", [schema]);
  } else if (
    !(
      await sql.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [
        schema,
      ])
    ).rows[0].locked
  )
    throw Error("이미 실행 중인 서버가 있습니다.");
  await sql.query(
    "CREATE SCHEMA IF NOT EXISTS " +
      schema +
      ";SET search_path TO " +
      schema +
      ";CREATE TABLE IF NOT EXISTS config(admin text PRIMARY KEY);ALTER TABLE config ADD COLUMN IF NOT EXISTS initialized boolean NOT NULL DEFAULT false",
  );
  const db = {
    ...(await sql.query("SELECT admin,initialized FROM config")).rows[0],
  };
  await sql.query(fs.readFileSync("schema.sql", "utf8"));
  const legacy =
    !!db.admin &&
    !(await sql.query("SELECT 1 FROM migrations WHERE version=1")).rowCount;
  if (legacy) {
    for (const table of ["devices", "users", "teams"])
      db[table] = (
        await sql.query("SELECT data FROM " + table + " ORDER BY pos")
      ).rows.map((r) => r.data);
  } else if (db.admin) await readRelations(sql, db);
  for (const table of tables) {
    await sql.query(
      "CREATE TABLE IF NOT EXISTS " +
        table +
        " (id text PRIMARY KEY, data jsonb NOT NULL, pos bigint GENERATED ALWAYS AS IDENTITY)",
    );
    db[table] = (
      await sql.query(
        "SELECT data FROM " +
          table +
          " ORDER BY pos" +
          ([
            "library",
            "audit",
            "pipelines",
            "catalog",
            "campaigns",
            "waves",
          ].includes(table)
            ? " DESC"
            : ""),
      )
    ).rows.map(({ data }) =>
      data?.env
        ? { ...data, env: environment(data.env, table + "/" + data.id, true) }
        : data,
    );
  }
  // Application audit rows are append-only. A database owner can still change DDL.
  await sql.query(`CREATE OR REPLACE FUNCTION protect_audit_rows() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'Audit records are append-only'; END;
    $$;
    CREATE OR REPLACE TRIGGER audit_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON audit
    FOR EACH STATEMENT EXECUTE FUNCTION protect_audit_rows()`);
  await sql.query(`CREATE TABLE IF NOT EXISTS agent_usage(
    id text NOT NULL,team text NOT NULL,name text NOT NULL,
    started timestamptz NOT NULL DEFAULT now(),ended timestamptz);
    CREATE UNIQUE INDEX IF NOT EXISTS agent_open ON agent_usage(id) WHERE ended IS NULL;
    CREATE INDEX IF NOT EXISTS agent_month ON agent_usage(team,started)`);
  async function persist(prev, next, beforeCommit) {
    await sql.query("BEGIN");
    try {
      if (!prev.admin)
        await sql.query("INSERT INTO config(admin) VALUES ($1)", [next.admin]);
      else if (prev.admin !== next.admin)
        await sql.query("UPDATE config SET admin=$1 WHERE admin=$2", [
          next.admin,
          prev.admin,
        ]);
      if (prev.admin && prev.admin !== next.admin)
        await sql.query(
          "DELETE FROM shared_sessions WHERE payload->>'admin'='true' OR payload->>'namedAdmin'='true'",
        );
      await meterAgents(sql,prev,next);
      await writeRelations(sql, prev, next);
      if (!prev.initialized && (prev.users?.length || next.users?.length)) {
        await sql.query("UPDATE config SET initialized=true");
        next.initialized = true;
      }
      await writeJobs(sql, prev.jobs, next.jobs || []);
      if (!prev.devices) await sql.query("INSERT INTO migrations VALUES(1)");
      for (const table of tables) {
        if (table === "audit") {
          const fresh = next.audit.filter((x) => !x.id).reverse();
          for (const row of fresh) row.id = token();
          if (fresh.length)
            await sql.query(
              "INSERT INTO audit(id,data) SELECT value->>'id',value FROM jsonb_array_elements($1)",
              [JSON.stringify(fresh)],
            );
          continue;
        }
        if (table === "library") {
          for (const row of next.library) {
            if (prev.library?.includes(row)) break;
            await sql.query(
              "INSERT INTO library(id,data) VALUES($1,$2) ON CONFLICT DO NOTHING",
              [
                row.id,
                row.env
                  ? { ...row, env: environment(row.env, table + "/" + row.id) }
                  : row,
              ],
            );
          }
          continue;
        }
        const old = new Map(
          prev[table]?.map((row) => [row.id ?? row, JSON.stringify(row)]),
        );
        for (const row of next[table] || []) {
          const id = typeof row === "string" ? row : (row.id ??= token());
          const data = JSON.stringify(row);
          if (data !== old.get(id))
            await sql.query(
              "INSERT INTO " +
                table +
                " (id,data) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
              [
                id,
                row.env
                  ? JSON.stringify({
                      ...row,
                      env: environment(row.env, table + "/" + id),
                    })
                  : data,
              ],
            );
          old.delete(id);
        }
        if (old.size)
          await sql.query("DELETE FROM " + table + " WHERE id=ANY($1)", [
            [...old.keys()],
          ]);
      }
      if (beforeCommit) await beforeCommit();
      await sql.query("COMMIT");
    } catch (e) {
      await sql.query("ROLLBACK");
      throw e;
    }
  }
  if (legacy)
    await persist(
      {
        admin: db.admin,
        library: db.library,
        audit: db.audit,
        pipelines: db.pipelines,
      },
      db,
    );
  if (!db.admin) {
    const source = dir + "/db.json";
    const initial = fs.existsSync(source)
      ? JSON.parse(fs.readFileSync(source))
      : { admin: token(), devices: [] };
    migrate(initial);
    await persist({}, initial);
    Object.assign(db, initial);
  }
  if (!db.initialized && db.users.length) {
    await sql.query("UPDATE config SET initialized=true");
    db.initialized = true;
  }
  await meterAgents(sql,{},db);
  db.jobs = await readJobs(sql);
  return { db, persist, sql };
}
