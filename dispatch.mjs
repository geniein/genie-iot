import fs from "node:fs";
import nodemailer from "nodemailer";
export const priority = (k) =>
  ["offline", "runtime", "storage", "http"].includes(k)
    ? "critical"
    : "warning";
export function policies(file = process.env.FLOW_ALERT_FILE) {
  if (!file) return [];
  const entries = JSON.parse(fs.readFileSync(file, "utf8"));
  const ids = new Set();
  for (const c of entries) {
    if (
      !c.team ||
      !/^[-a-zA-Z0-9_]{1,48}$/.test(c.id) ||
      ids.has(c.id) ||
      !["slack", "webhook", "email"].includes(c.type) ||
      !["warning", "critical"].includes(c.minimum) ||
      !Number.isInteger(c.delayMinutes) ||
      c.delayMinutes < 0 ||
      c.delayMinutes > 1440
    )
      throw Error("알림 정책 설정 오류");
    ids.add(c.id);
    if (c.type === "email") {
      if (!c.host || !c.from || !c.to || !Number.isInteger(c.port))
        throw Error("SMTP 설정 오류");
    } else {
      const u = new URL(c.url);
      if (
        u.protocol !== "https:" &&
        !(u.protocol === "http:" && u.hostname === "127.0.0.1")
      )
        throw Error("알림 주소는 HTTPS가 필요합니다.");
    }
  }
  return entries;
}
export async function deliver(c, event) {
  const title = { open: "발생", escalate: "미확인 재알림", resolved: "해제" }[
    event.phase
  ];
  const text = [
    "Flow Platform",
    title,
    event.severity === "critical" ? "긴급" : "경고",
    event.team,
    event.project,
    event.name,
    event.location,
    event.kind,
    new Date(event.opened).toISOString(),
  ]
    .filter(Boolean)
    .join(" · ");
  if (c.type === "email") {
    const client = nodemailer.createTransport({
      host: c.host,
      port: c.port,
      secure: c.port === 465,
      requireTLS: true,
      auth: c.user ? { user: c.user, pass: c.password } : undefined,
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10000,
    });
    await client.sendMail({
      from: c.from,
      to: c.to,
      subject: "Flow Platform · " + title,
      text,
    });
    return;
  }
  const response = await fetch(c.url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify(
      c.type === "slack"
        ? {
            text: text
              .replaceAll("&", "&amp;")
              .replaceAll("<", "&lt;")
              .replaceAll(">", "&gt;"),
            mrkdwn: false,
            link_names: false,
          }
        : event,
    ),
  });
  await response.body?.cancel();
  if (!response.ok) throw Error("알림 응답 오류");
}
export async function pending(sql, channels, now = Date.now()) {
  const work = [];
  for (const c of channels) {
    if (c.until > now) continue;
    const phase = c.delayMinutes ? "escalate" : "open";
    await sql.query(
      `INSERT INTO notification_log(incident,phase,channel,due)
 SELECT i.id,$1,$2,$3 FROM incidents i JOIN instances d ON d.id=i.instance
 WHERE d.team=$4 AND i.resolved IS NULL AND i.acknowledged IS NULL AND i.opened<=$5
 AND ($7='' OR d.project=$7) AND ($8::text[]='{}' OR i.kind=ANY($8)) AND ($6 OR i.kind IN ('offline','runtime','storage','http')) ON CONFLICT DO NOTHING`,
      [
        phase,
        c.id,
        now,
        c.team,
        now - c.delayMinutes * 60000,
        c.minimum === "warning",
        c.project || "",
        c.kinds || [],
      ],
    );
    await sql.query(
      `INSERT INTO notification_log(incident,phase,channel,due)
 SELECT i.id,'resolved',$1,$2 FROM notification_log n JOIN incidents i ON n.incident=i.id
 WHERE n.channel=$1 AND n.sent IS NOT NULL AND n.phase<>'resolved' AND i.resolved IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM notification_log r WHERE r.incident=i.id AND r.phase='resolved' AND r.channel=$1)
 ON CONFLICT DO NOTHING`,
      [c.id, now],
    );
    const rows = (
      await sql.query(
        `SELECT n.incident,n.phase,n.attempts,i.instance,i.kind,i.opened::float8,i.resolved::float8,d.team,d.project,d.name,
 concat_ws(' / ',nullif(m.factory,''),nullif(m.line,''),nullif(m.equipment,'')) AS location
 FROM notification_log n JOIN incidents i ON n.incident=i.id JOIN instances d ON d.id=i.instance LEFT JOIN monitor_rules m ON m.instance=d.id
 WHERE n.channel=$1 AND d.team=$2 AND n.due<=$3 AND n.sent IS NULL AND n.attempts<4
 AND ($7='' OR d.project=$7) AND ($8::text[]='{}' OR i.kind=ANY($8)) AND (n.phase='resolved' OR (i.resolved IS NULL AND i.acknowledged IS NULL AND n.phase=$4 AND i.opened<=$5 AND ($6 OR i.kind IN ('offline','runtime','storage','http'))))
 ORDER BY n.due LIMIT 4`,
        [
          c.id,
          c.team,
          now,
          phase,
          now - c.delayMinutes * 60000,
          c.minimum === "warning",
          c.project || "",
          c.kinds || [],
        ],
      )
    ).rows;
    for (const { attempts, ...event } of rows)
      work.push({
        c,
        event: { ...event, severity: priority(event.kind) },
        attempts,
      });
  }
  return work;
}
export function record(sql, { c, event, attempts }, ok, now = Date.now()) {
  return sql.query(
    "UPDATE notification_log SET attempts=attempts+1,sent=$4,due=$5 WHERE incident=$1 AND phase=$2 AND channel=$3",
    [
      event.incident,
      event.phase,
      c.id,
      ok ? now : null,
      now + 10000 * 4 ** attempts,
    ],
  );
}
export async function report(sql, db, user, { team, days, ids }) {
  if (
    ![1, 7, 30].includes(days) ||
    !Array.isArray(ids) ||
    !db.teams.includes(team) ||
    (user.role !== "admin" && team !== user.team)
  )
    throw Object.assign(Error("보고서 범위를 확인하세요."), { code: 403 });
  const selected = new Set(ids);
  const allowed = db.devices.filter(
    (d) =>
      d.team === team &&
      selected.has(d.id) &&
      (user.role === "admin" || !user.project || d.app === user.project),
  );
  if (allowed.length !== selected.size)
    throw Object.assign(Error("장치 접근 권한이 없습니다."), { code: 403 });
  const start = Date.now() - days * 86400000;
  const rows = (
    await sql.query(
      `SELECT i.instance,i.kind,count(*)::int AS total,count(i.resolved)::int AS closed,
 sum(i.resolved-i.opened)::float8 AS duration,count(i.acknowledged)::int AS acknowledged,
 count(*) FILTER(WHERE EXISTS(SELECT 1 FROM notification_log n WHERE n.incident=i.id AND n.attempts>=4 AND n.sent IS NULL))::int AS failed
 FROM incidents i WHERE i.instance=ANY($1::text[]) AND i.opened>=$2 GROUP BY i.instance,i.kind`,
      [ids, start],
    )
  ).rows;
  const map = new Map(allowed.map((d) => [d.id, d]));
  const data = rows.map((r) => ({
    ...r,
    severity: priority(r.kind),
    device: map.get(r.instance).name,
  }));
  const deployments = allowed.flatMap((d) =>
    d.versions.flatMap((v, i) =>
      v.time >= start
        ? [
            {
              device: d.name,
              instance: d.id,
              version: i + 1,
              time: v.time,
              outcome: v.outcome,
              actor: v.actor,
            },
          ]
        : [],
    ),
  );
  return { start, days, data, deployments };
}

const alarmKinds = [
  "cpu",
  "ram",
  "disk",
  "reserve",
  "watchdog",
  "runtime",
  "equipment",
  "storage",
  "http",
  "offline",
];
export function effectiveChannels(channels, db) {
  return channels.map((c) => {
    const rule = db.catalog.find(
      (x) =>
        x.kind === "notification-policy" &&
        x.team === c.team &&
        x.channel === c.id,
    );
    return {
      ...c,
      project: rule?.project || "",
      kinds: rule?.kinds || [],
      until: rule?.until || 0,
      revision: rule?.revision || 0,
    };
  });
}
export async function notifications(sql, db, user, p, channels) {
  const { team, action, channel } = p;
  const check = (ok, error, code = 409) => {
    if (!ok) throw Object.assign(Error(error), { code });
  };
  check(
    user.role === "admin" && db.teams.includes(team),
    "알림 관리자 권한이 필요합니다.",
    403,
  );
  const available = effectiveChannels(channels, db).filter(
    (c) => c.team === team,
  );
  if (action === "list") {
    const rows = (
      await sql.query(
        `SELECT n.channel,n.incident,n.phase,n.attempts,n.due::float8,n.sent::float8,d.name,d.project,i.kind,i.opened::float8,
 CASE WHEN n.sent IS NOT NULL THEN 'sent'
 WHEN n.phase<>'resolved' AND (i.acknowledged IS NOT NULL OR i.resolved IS NOT NULL) THEN 'closed'
 WHEN n.attempts>=4 THEN 'failed' ELSE 'pending' END AS status
 FROM notification_log n JOIN incidents i ON n.incident=i.id JOIN instances d ON i.instance=d.id
 WHERE d.team=$1 ORDER BY coalesce(n.sent,n.due) DESC LIMIT 100`,
        [team],
      )
    ).rows;
    return {
      rows,
      channels: available.map(
        ({
          id,
          type,
          minimum,
          delayMinutes,
          kinds,
          project,
          until,
          revision,
        }) => ({
          id,
          type,
          minimum,
          delayMinutes,
          kinds,
          project,
          until,
          revision,
        }),
      ),
    };
  }
  const c = available.find((x) => x.id === channel);
  check(c, "등록된 채널을 확인하세요.");
  const now = Date.now();
  let event, persist;
  if (action === "policy") {
    check(c.revision === p.revision, "다른 관리자가 정책을 변경했습니다.");
    check(
      typeof p.project === "string" &&
        (!p.project ||
          db.devices.some((d) => d.team === team && d.app === p.project)),
      "앱을 확인하세요.",
    );
    check(
      Array.isArray(p.kinds) &&
        p.kinds.length <= alarmKinds.length &&
        p.kinds.every((k) => alarmKinds.includes(k)) &&
        [0, 15, 60, 240, null].includes(p.minutes),
      "유형과 일시정지 시간을 확인하세요.",
    );
    let rule = db.catalog.find(
      (x) =>
        x.kind === "notification-policy" &&
        x.team === team &&
        x.channel === channel,
    );
    if (!rule) {
      rule = {
        kind: "notification-policy",
        id: crypto.randomUUID(),
        team,
        channel,
      };
      db.catalog.push(rule);
    }
    Object.assign(rule, {
      project: p.project,
      kinds: [...new Set(p.kinds)],
      revision: c.revision + 1,
      until:
        p.minutes === null ? c.until : p.minutes ? now + p.minutes * 60000 : 0,
    });
    event =
      "알림 정책 변경 · " +
      (rule.project || "전체 앱") +
      " · " +
      (rule.kinds.join(",") || "전체 유형") +
      " · " +
      (rule.until > now
        ? new Date(rule.until).toISOString() + "까지 중지"
        : "활성");
  } else {
    check(
      action === "retry" && c.until <= now,
      "일시정지 상태이거나 잘못된 요청입니다.",
    );
    persist = async () => {
      const result = await sql.query(
        `UPDATE notification_log n SET attempts=0,due=$1 FROM incidents i JOIN instances d ON d.id=i.instance
 WHERE n.incident=i.id AND d.team=$2 AND n.channel=$3 AND n.incident=$4 AND n.phase=$5 AND n.sent IS NULL AND n.attempts>=4
 AND ($6='' OR d.project=$6) AND ($7::text[]='{}' OR i.kind=ANY($7)) AND (n.phase='resolved' OR (i.acknowledged IS NULL AND i.resolved IS NULL AND n.phase=$8 AND ($9 OR i.kind IN ('offline','runtime','storage','http'))))`,
        [
          now,
          team,
          channel,
          p.incident,
          p.phase,
          c.project,
          c.kinds,
          c.delayMinutes ? "escalate" : "open",
          c.minimum === "warning",
        ],
      );
      check(result.rowCount === 1, "재시도할 수 없는 알림입니다.");
    };
    event = "알림 재시도 요청 · " + p.incident + " · " + p.phase;
  }
  db.audit.unshift({
    team,
    name: channel,
    app: "알림",
    actor: user.name,
    time: now,
    event,
  });
  return { ok: true, persist };
}
