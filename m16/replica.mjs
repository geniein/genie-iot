import { randomBytes } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { docker, lab } from "./env.mjs";
import assert from "node:assert/strict";
const image = "postgres:17-alpine";
export async function until(fn, timeout = 30000) {
  const end = performance.now() + timeout;
  let last;
  while (performance.now() < end) {
    try {
      if (fn()) return;
    } catch (e) {
      last = e;
    }
    await wait(300);
  }
  throw Error(
    "PostgreSQL timeout " + (last?.stderr?.toString().slice(-180) || ""),
  );
}
export class Replicas {
  network = "m16-repl-" + randomBytes(6).toString("hex");
  secret = randomBytes(24).toString("hex");
  members = new Set();
  serial = 0;
  create(...args) {
    const name = this.network + "-" + ++this.serial;
    docker(
      "run",
      "-d",
      "--name",
      name,
      "--network",
      this.network,
      ...(args.length ? ["--user", "postgres"] : []),
      "-e",
      "POSTGRES_PASSWORD=" + this.secret,
      "-e",
      "PGPASSWORD=" + this.secret,
      "--tmpfs",
      "/var/lib/postgresql/data:rw,size=512m,uid=70,gid=70,mode=0700",
      image,
      ...args,
    );
    this.members.add(name);
    return name;
  }
  query(q, node = this.primary) {
    assert.ok(this.members.has(node));
    return docker(
      "exec",
      node,
      "psql",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "postgres",
      "-Atq",
      "-c",
      q,
    );
  }
  async init() {
    lab();
    docker("network", "create", "--internal", this.network);
    this.primary = this.create();
    await until(() =>
      docker("exec", this.primary, "pg_isready", "-h", "127.0.0.1").includes(
        "accepting connections",
      ),
    );
    docker(
      "exec",
      this.primary,
      "sh",
      "-c",
      'echo "host replication postgres 0.0.0.0/0 scram-sha-256" >> "$PGDATA/pg_hba.conf"',
    );
    this.query("SELECT pg_reload_conf()");
    await this.join();
  }
  async join() {
    const node = this.create(
      "sh",
      "-ec",
      'exec sh -ec \'pg_basebackup -D "$PGDATA" -h ' +
        this.primary +
        ' -U postgres -X stream -R -c fast; exec postgres -D "$PGDATA"\'',
    );
    await until(
      () =>
        this.query(
          "SELECT count(*) FROM pg_stat_replication WHERE state='streaming'",
        ) === "1",
    );
    this.replica = node;
    this.query("ALTER SYSTEM SET synchronous_standby_names='*'");
    this.query("SELECT pg_reload_conf()");
    await until(
      () =>
        this.query(
          "SELECT count(*) FROM pg_stat_replication WHERE sync_state='sync'",
        ) === "1",
    );
  }
  async monitor(signal) {
    let misses = 0;
    while (!signal.aborted) {
      await wait(300);
      if (signal.aborted) return;
      try {
        if (
          docker(
            "inspect",
            "-f",
            "{{len .NetworkSettings.Networks}}",
            this.primary,
          ) === "1" &&
          this.query(
            "SELECT count(*) FROM pg_stat_replication WHERE state='streaming'",
          ) === "1"
        ) {
          misses = 0;
          continue;
        }
      } catch {}
      if (++misses < 3) continue;
      const old = this.primary,
        next = this.replica;
      assert.ok(this.members.has(old) && this.members.has(next));
      if (docker("inspect", "-f", "{{.State.Running}}", old) === "true")
        docker("kill", old);
      assert.equal(docker("inspect", "-f", "{{.State.Running}}", old), "false");
      assert.equal(this.query("select pg_is_in_recovery()", next), "t");
      this.query("ALTER SYSTEM RESET synchronous_standby_names", next);
      this.query("SELECT pg_reload_conf()", next);
      assert.equal(this.query("SELECT pg_promote(true,10)", next), "t");
      this.primary = next;
      this.replica = null;
      docker("rm", "-fv", old);
      this.members.delete(old);
      return;
    }
  }
  close() {
    for (const name of this.members)
      try {
        docker("rm", "-fv", name);
      } catch {}
    docker("network", "rm", this.network);
  }
}
