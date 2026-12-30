import { randomUUID } from "node:crypto";
function check(ok, message) {
  if (!ok) throw Object.assign(Error(message), { code: 409 });
}
export function inventory(rows, packages, plans) {
  const policy = rows.find((x) => x.kind === "repository-policy");
  const keep = policy?.keep ?? 3,
    quota = policy?.quota ?? 0;
  const protectedIds = new Set(
    plans.flatMap((x) => [x.target, x.current, x.previous]),
  );
  const counts = new Map();
  let used = 0,
    archivedBytes = 0;
  const entries = packages
    .slice()
    .sort((a, b) => b.created - a.created)
    .map((x) => {
      const size = x.size ?? JSON.parse(x.payload).size ?? 0;
      used += size;
      if (x.archived) archivedBytes += size;
      const key = JSON.stringify([
        x.app,
        x.platform || "linux",
        x.arch,
        x.runtime,
      ]);
      if (!x.archived) counts.set(key, (counts.get(key) || 0) + 1);
      const inUse = protectedIds.has(x.id);
      return {
        ...x,
        size,
        inUse,
        candidate: !inUse && !x.pinned && !x.archived && counts.get(key) > keep,
      };
    });
  return {
    entries,
    policy: {
      keep,
      quota,
      revision: policy?.revision || 0,
      used,
      archivedBytes,
    },
  };
}
export function maintain(db, user, p, view) {
  const { action, team } = p;
  const { entries, policy } = view;
  const item = db.catalog.find(
    (x) => x.team === team && x.kind === "software" && x.id === p.id,
  );
  let event;
  if (action === "policy") {
    check(
      Number.isInteger(p.keep) &&
        p.keep >= 1 &&
        p.keep <= 100 &&
        Number.isInteger(p.quota) &&
        p.quota >= 0 &&
        p.quota <= 1048576,
      "보관 수 또는 용량을 확인하세요.",
    );
    check(p.revision === policy.revision, "저장소 정책이 변경되었습니다.");
    let rule = db.catalog.find(
      (x) => x.team === team && x.kind === "repository-policy",
    );
    if (!rule) {
      rule = { id: randomUUID(), kind: "repository-policy", team };
      db.catalog.push(rule);
    }
    Object.assign(rule, {
      keep: p.keep,
      quota: p.quota,
      revision: policy.revision + 1,
    });
    event =
      "보관 기준 " +
      p.keep +
      "개 · " +
      (p.quota ? p.quota + " MiB" : "용량 제한 없음");
  } else if (action === "archive-old") {
    const ids = entries.filter((x) => x.candidate).map((x) => x.id);
    check(
      ids.length && JSON.stringify(ids) === JSON.stringify(p.ids),
      "정리 대상이 변경되었습니다.",
    );
    const selected = new Set(ids);
    for (const x of db.catalog)
      if (x.kind === "software" && x.team === team && selected.has(x.id))
        x.archived = Date.now();
    event = "이전 버전 보관 " + ids.length + "개 · " + ids.join(", ");
  } else {
    const info = entries.find((x) => x.id === p.id);
    check(item && info, "등록된 버전을 찾을 수 없습니다.");
    if (action === "pin" || action === "unpin") {
      check(!item.archived, "보관함에서 먼저 복원하세요.");
      item.pinned = action === "pin";
      event = item.pinned ? "버전 고정" : "고정 해제";
    } else if (action === "restore-package") {
      check(
        item.archived && p.archived === item.archived,
        "보관 상태가 변경되었습니다.",
      );
      delete item.archived;
      event = "보관함에서 복원";
    } else {
      check(!info.inUse && !item.pinned, "배포, 복구 또는 고정된 버전입니다.");
      if (action === "archive") {
        check(!item.archived, "이미 보관된 버전입니다.");
        item.archived = Date.now();
        event = "버전 보관";
      } else {
        check(
          action === "purge" &&
            item.archived &&
            p.archived === item.archived &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
              item.id,
            ),
          "보관 상태가 변경되었습니다.",
        );
        db.catalog = db.catalog.filter((x) => x !== item);
        event = "보관 버전 영구 삭제 · " + item.id;
      }
    }
  }
  db.audit.unshift({
    team,
    actor: user.name,
    app: "Software",
    name: item ? item.app + " " + item.version : "저장소",
    time: Date.now(),
    event,
  });
  return { ok: true };
}
