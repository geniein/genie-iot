import { hash, token } from "./fleet.mjs";
function check(ok, message, code = 400) {
  if (!ok) throw Object.assign(Error(message), { code });
}
export function configCommand(db, user, p, reports) {
  check(user.role === "admin", "관리자 전용", 403);
  const d = db.devices.find((x) => x.id === p.id);
  const report = reports.get(p.id);
  check(
    d &&
      !d.disabled &&
      !d.pendingApproval &&
      !d.monitorOnly &&
      report?.configCapable &&
      Date.now() - report.seen < 8000,
    "지원 Agent 연결을 확인하세요.",
    409,
  );
  let row = db.catalog.find(
    (x) => x.kind === "managed-config" && x.device === p.id,
  );
  check(
    (row?.digest || "") === (p.expected || ""),
    "다른 관리자가 설정을 변경했습니다.",
    409,
  );
  const files = JSON.parse(row?.configPayload || "{}");
  check(
    typeof p.name === "string" &&
      /^[A-Za-z0-9][A-Za-z0-9_-]{0,42}\.json$/.test(p.name),
    "파일 이름은 영문, 숫자, _ 또는 - 와 .json 확장자를 사용하세요.",
  );
  if (p.action === "download") {
    check(
      row && report.configDigest === row.digest && Object.hasOwn(files, p.name),
      "장치 반영을 기다리세요.",
      409,
    );
    return { file: files[p.name] };
  }
  if (p.action === "remove") {
    check(Object.hasOwn(files, p.name), "파일을 찾을 수 없습니다.");
    delete files[p.name];
  } else {
    check(
      p.action === "upload" &&
        p.file &&
        typeof p.file === "object" &&
        !Array.isArray(p.file),
      "JSON 객체가 필요합니다.",
    );
    files[p.name] = p.file;
  }
  const body = JSON.stringify(files);
  check(
    Object.keys(files).length <= 8 && Buffer.byteLength(body) <= 16384,
    "설정은 최대 8개, 합계 16 KiB입니다.",
  );
  if (!row) {
    row = { id: token(), kind: "managed-config", device: d.id, team: d.team };
    db.catalog.unshift(row);
  }
  Object.assign(row, {
    configPayload: body,
    digest: hash(body),
    names: Object.keys(files),
    created: Date.now(),
  });
  db.audit.unshift({
    team: d.team,
    app: d.app,
    name: d.name,
    actor: user.name,
    event: "설정 파일 " + p.action + " · " + p.name,
    time: Date.now(),
  });
  return { digest: row.digest };
}
