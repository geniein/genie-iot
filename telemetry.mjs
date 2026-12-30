export async function telemetry(sql) {
  const history = new Map(),
    pending = [];
  let aggregatedThrough = 0;
  const cutoff = () => Date.now() - 600000;
  function add(id, point) {
    const list = history.get(id) || [];
    list.push(point);
    if (list.length > 121) list.shift();
    history.set(id, list);
  }
  const rows = (
    await sql.query(
      "SELECT instance,taken::float8 AS time,cpu,ram,disk FROM samples WHERE taken>$1 ORDER BY taken",
      [cutoff()],
    )
  ).rows;
  for (const { instance, ...row } of rows) add(instance, row);
  return {
    report(id, r) {
      const time = r.seen;
      if (time - (history.get(id)?.at(-1)?.time || 0) < 5000) return;
      const point = {
        time,
        disk: Number.isFinite(r.disk) ? r.disk : null,
        cpu: Number.isFinite(r.cpu) ? Math.min(100, Math.max(0, r.cpu)) : null,
        ram:
          r.total > 0 && Number.isFinite(r.memory)
            ? Math.min(100, Math.max(0, (r.memory / r.total) * 100))
            : null,
      };
      if (point.cpu == null && point.ram == null && point.disk == null) return;
      add(id, point);
      pending.push({ instance: id, ...point });
    },
    remove(id) {
      history.delete(id);
      for (let i = pending.length - 1; i >= 0; i--)
        if (pending[i].instance === id) pending.splice(i, 1);
    },
    read(id) {
      return (history.get(id) || []).filter((x) => x.time >= cutoff());
    },
    async range(ids, minutes) {
      const now = Date.now();
      const series = ids.map((id) => ({ id, points: [] }));
      if (minutes === 10) {
        for (const item of series) item.points = this.read(item.id);
      } else {
        const start = now - minutes * 60000;
        const { rows } = await sql.query(
          "SELECT instance,taken::float8 AS time,cpu,ram,disk,cpu_peak,ram_peak,disk_peak FROM resource_minutes WHERE instance=ANY($1::text[]) AND taken>=$2 ORDER BY taken",
          [ids, start],
        );
        for (const { instance, ...r } of rows)
          series.find((x) => x.id === instance).points.push(r);
        for (const item of series) {
          const points = this.read(item.id).filter(
            (x) => x.time >= aggregatedThrough,
          );
          const buckets = new Map();
          for (const x of points) {
            const time = Math.floor(x.time / 60000) * 60000;
            if (!buckets.has(time)) buckets.set(time, []);
            buckets.get(time).push(x);
          }
          for (const [time, group] of buckets) {
            const point = { time };
            for (const key of ["cpu", "ram", "disk"]) {
              const values = group.map((r) => r[key]).filter(Number.isFinite);
              point[key] = values.length
                ? values.reduce((a, b) => a + b, 0) / values.length
                : null;
              point[key + "_peak"] = values.length ? Math.max(...values) : null;
            }
            if (item.points.at(-1)?.time === time) item.points.pop();
            if (time > (item.points.at(-1)?.time || 0)) item.points.push(point);
          }
        }
      }
      return { now, minutes, series };
    },
    async flush() {
      const n = pending.length;
      if (n) {
        await sql.query(
          "INSERT INTO samples SELECT instance,time,cpu,ram,disk FROM jsonb_to_recordset($1::jsonb) AS t(instance text,time bigint,cpu real,ram real,disk real) ON CONFLICT DO NOTHING",
          [JSON.stringify(pending.slice(0, n))],
        );
        pending.splice(0, n);
      }
      const end = Math.floor(Date.now() / 60000) * 60000;
      if (end > aggregatedThrough) {
        await sql.query(
          `INSERT INTO resource_minutes(instance,taken,cpu,ram,disk,cpu_peak,ram_peak,disk_peak)
          SELECT instance,(taken/60000)*60000,avg(cpu),avg(ram),avg(disk),max(cpu),max(ram),max(disk)
          FROM samples WHERE taken >= $1 AND taken < $2 GROUP BY instance,(taken/60000)*60000
          ON CONFLICT(instance,taken) DO NOTHING`,
          [aggregatedThrough, end],
        );
        aggregatedThrough = end;
        await sql.query("DELETE FROM resource_minutes WHERE taken<$1", [
          end - 86400000,
        ]);
      }
      await sql.query("DELETE FROM samples WHERE taken<$1", [cutoff()]);
    },
  };
}
