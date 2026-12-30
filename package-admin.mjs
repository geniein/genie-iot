import fs from "node:fs";
import path from "node:path";
import {
  profileId,
  packProfile,
  installProfile,
  read,
  identity,
} from "./agent/offline.mjs";
import { check } from "./operations.mjs";
export const approved = "agent/profiles";
const inbox = () => path.join(process.env.STATE || ".state", "package-inbox");
export function managePackages(db, user, { action, name, bundle }) {
  check(user.role === "admin", "관리자 권한이 필요합니다.", 403);
  const parent = inbox();
  if (action === "list") {
    return {
      pending: (fs.existsSync(parent) ? fs.readdirSync(parent) : [])
        .filter(
          (n) => profileId.test(n) && !fs.existsSync(path.join(approved, n)),
        )
        .flatMap((n) => {
          try {
            const dir = path.join(parent, n);
            if (identity(dir) !== n) return [];
            return [{ name: n, ...read(dir, "review.json") }];
          } catch {
            return [];
          }
        }),
    };
  }
  check(
    typeof name === "string" && profileId.test(name),
    "프로필 ID를 확인하세요.",
  );
  const src = path.join(parent, name),
    dest = path.join(approved, name);
  if (action === "upload") {
    check(
      bundle?.name === name &&
        !fs.existsSync(src) &&
        !fs.existsSync(src + ".blocked") &&
        !fs.existsSync(dest),
      "이미 등록되었거나 잘못된 번들입니다.",
    );
    try {
      installProfile(parent, bundle);
    } catch {
      check(false, "파일 형식과 체크섬을 확인하세요.");
    }
  } else if (action === "approve") {
    check(
      fs.existsSync(src) && !fs.existsSync(dest),
      "등록 상태가 변경됐습니다.",
      409,
    );
    const { inventory, audit } = read(src, "review.json");
    check(
      audit?.high === 0 &&
        audit.critical === 0 &&
        Number.isInteger(audit.total),
      "감사 결과가 없거나 높은 위험이 발견됐습니다.",
    );
    const allowed = process.env.FLOW_ALLOWED_LICENSES?.split(",");
    check(
      Array.isArray(inventory) &&
        inventory.length &&
        inventory.every(
          (p) =>
            typeof p.license === "string" &&
            (!allowed || allowed.includes(p.license)),
        ),
      "라이선스 정책을 확인하세요.",
    );
    installProfile(approved, packProfile(src, name));
  } else if (action === "reject" || action === "revoke") {
    const from = action === "reject" ? src : dest;
    check(
      fs.existsSync(from) &&
        !fs.existsSync(action === "reject" ? dest : src + ".blocked"),
      "등록 상태가 변경됐습니다.",
      409,
    );
    if (action === "revoke")
      check(
        !db.devices.some((d) => d.versions.at(-1)?.profile === name),
        "현재 배포에서 사용 중입니다.",
        409,
      );
    const retired = path.join(path.dirname(from), ".retired");
    fs.mkdirSync(retired, { recursive: true });
    fs.renameSync(from, path.join(retired, name + "-" + Date.now()));
    if (action === "revoke" && !fs.existsSync(src))
      fs.writeFileSync(src + ".blocked", name, { flag: "wx" });
    if (action === "revoke" && fs.existsSync(src))
      fs.renameSync(src, src + ".blocked");
  } else check(false, "지원하지 않는 작업입니다.");
  db.audit.unshift({
    time: Date.now(),
    team: db.teams[0],
    name: "패키지 관리",
    actor: user.name,
    event: action + " · " + name,
  });
  return { ok: true };
}
