import { randomUUID } from "node:crypto";
export const policy = (db, team) =>
  db.catalog?.find((x) => x.kind === "operator-policy" && x.team === team) ||
  {};
export function allowed(db, user, route, input) {
  if (user.role !== "operator") return true;
  const p = policy(db, user.team);
  if (route === "/editor" || route === "/editor-ticket") return !p.blockEditor;
  if (
    route === "/restore" ||
    (route === "/command" && input.action === "deploy")
  )
    return !p.blockDeploy;
  if (route === "/command") return !p.blockControl;
  if (
    ["/pipeline", "/promote", "/retry-stage", "/abort-pipeline"].includes(route)
  )
    return !p.blockPipeline;
  return true;
}
export function configureTeam(db, user, input) {
  const { team } = input;
  if (user.role !== "admin" || !db.teams.includes(team))
    throw Object.assign(Error("관리자 전용"), { code: 403 });
  const keys = [
    "blockDeploy",
    "blockControl",
    "blockPipeline",
    "blockEditor",
    "approval",
  ];
  if (keys.some((k) => typeof input[k] !== "boolean"))
    throw Object.assign(Error("정책 항목을 확인하세요."), { code: 400 });
  const p = policy(db, team);
  if (!p.id) {
    Object.assign(p, { kind: "operator-policy", id: randomUUID(), team });
    db.catalog.unshift(p);
  }
  for (const k of keys) p[k] = input[k];
  db.audit.unshift({
    team,
    actor: user.name,
    name: "운영자 권한",
    app: "Platform",
    event: "정책 변경 · " + (keys.filter((k) => p[k]).join(", ") || "기본값"),
    time: Date.now(),
  });
  return { ok: true };
}
