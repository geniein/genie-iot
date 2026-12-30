import bcrypt from "bcryptjs";
import { token, hash } from "./fleet.mjs";

function check(ok, error, code = 400) {
  if (!ok) throw Object.assign(Error(error), { code });
}
function text(s) {
  check(
    typeof s === "string" &&
      s.trim().length &&
      s.length <= 64 &&
      !/[\x00-\x1f]/.test(s),
    "이름과 아이디는 1~64자로 입력하세요.",
  );
  return s.trim();
}
async function password(value) {
  check(
    typeof value === "string" &&
      value.length >= 12 &&
      Buffer.byteLength(value) <= 72,
    "비밀번호는 12자 이상, 72바이트 이하여야 합니다.",
  );
  return bcrypt.hash(value, 11);
}
export function accessInfo(db, admin = false) {
  const rows = db.access_requests || [];
  const config = rows.find((x) => x.kind === "policy");
  const setup = !db.users.some((u) => u.role === "admin");
  return {
    setup,
    firstRun: !db.initialized && db.users.length === 0,
    mode: config?.mode || "invite",
    otp: !!process.env.FLOW_ADMIN_OTP_FILE,
    ...(admin
      ? {
          team: config?.team || db.teams[0],
          requests: rows
            .filter((r) => r.expires > Date.now())
            .map(({ id, kind, login, name, role, team, expires }) => ({
              id,
              kind,
              login,
              name,
              role,
              team,
              expires,
            })),
        }
      : {}),
  };
}
const limits = new Map();
export function limitAccess(action) {
  const now = Date.now(),
    key = action === "forgot" ? "forgot" : "create";
  const recent = (limits.get(key) || []).filter((t) => t > now - 60000);
  check(recent.length < 20, "요청이 많습니다. 잠시 후 다시 시도하세요.", 429);
  limits.set(key, [...recent, now]);
}
export async function accounts(db, actor, input) {
  const { action } = input;
  const now = Date.now();
  const rows = (db.access_requests = (db.access_requests || []).filter(
    (x) => x.kind === "policy" || x.expires > now,
  ));
  const info = accessInfo(db, true);
  const audit = (u, event) =>
    db.audit.unshift({
      team: u.team,
      name: u.name || u.login || "계정 관리",
      actor:
        actor?.name || (action === "bootstrap" ? "최초 설정" : "계정 신청"),
      event,
      time: now,
    });
  const remove = (r) => rows.splice(rows.indexOf(r), 1);
  const byLogin = (login) => db.users.find((u) => u.login === login);
  const unique = (login) =>
    check(
      !byLogin(login) &&
        !rows.some((r) => r.kind === "pending" && r.login === login),
      "이미 등록되었거나 승인 대기 중인 아이디입니다.",
      409,
    );
  const add = (u) => {
    db.users.push({
      id: token(),
      name: u.name,
      login: u.login,
      team: u.team,
      role: u.role,
      passwordHash: u.passwordHash,
      epoch: 0,
      suspended: false,
    });
    audit(u, "계정 생성 · " + u.role);
  };
  const linked = (kind) => {
    check(
      typeof input.code === "string" && /^[a-f0-9]{48}$/.test(input.code),
      "링크를 확인하세요.",
    );
    const digest = hash(input.code);
    const r = rows.find((x) => x.kind === kind && x.digest === digest);
    check(r, "링크가 만료되었거나 이미 사용되었습니다.", 410);
    return r;
  };
  if (action === "forgot") {
    const login = text(input.login).toLowerCase(),
      u = byLogin(login);
    if (
      u &&
      !u.suspended &&
      !rows.some((x) => x.user === u.id && ["forgot", "reset"].includes(x.kind))
    ) {
      rows.push({
        id: token(),
        kind: "forgot",
        team: u.team,
        login,
        user: u.id,
        expires: now + 86400000,
      });
      audit(u, "비밀번호 복구 요청");
    }
    return { ok: true };
  }
  if (action === "reset") {
    const r = linked("reset"),
      u = db.users.find((x) => x.id === r.user);
    check(
      u && !u.suspended && (u.epoch || 0) === r.epoch,
      "재설정 링크가 만료되었습니다.",
      410,
    );
    u.passwordHash = await password(input.password);
    u.epoch = r.epoch + 1;
    remove(r);
    audit(u, "복구 링크로 비밀번호 변경");
    return { ok: true };
  }
  if (action === "signup") {
    const invite = input.code ? linked("invite") : null;
    check(
      invite || info.mode !== "invite",
      "관리자가 발급한 초대 링크가 필요합니다.",
      403,
    );
    const login = text(input.login).toLowerCase();
    unique(login);
    const u = {
      login,
      name: text(input.name),
      passwordHash: await password(input.password),
      team: invite?.team || info.team,
      role: invite?.role || "viewer",
    };
    if (invite) remove(invite);
    else if (info.mode === "approval") {
      rows.push({
        ...u,
        id: token(),
        kind: "pending",
        expires: now + 7 * 86400000,
      });
      audit(u, "가입 승인 요청");
      return { pending: true };
    }
    add(u);
    return { ok: true };
  }
  if (action === "bootstrap") {
    check(info.firstRun, "이미 계정이 등록되었습니다. 로그인하세요.", 409);
  } else check(actor?.role === "admin", "관리자 권한이 필요합니다.", 403);
  if (action === "setup" || action === "bootstrap") {
    check(info.setup, "최초 관리자 설정이 이미 완료되었습니다.", 409);
    const login = text(input.login).toLowerCase();
    unique(login);
    add({
      login,
      name: text(input.name),
      team: db.teams[0],
      role: "admin",
      passwordHash: await password(input.password),
    });
  } else if (action === "policy") {
    check(
      ["invite", "approval", "public"].includes(input.mode) &&
        db.teams.includes(input.team),
      "가입 정책과 팀을 확인하세요.",
    );
    const policy = rows.find((x) => x.kind === "policy");
    if (policy) remove(policy);
    rows.push({
      id: "policy",
      kind: "policy",
      mode: input.mode,
      team: input.team,
    });
    audit(input, "가입 정책 변경 · " + input.mode);
  } else if (action === "invite" || action === "issue-reset") {
    const code = token(),
      r = { id: token(), digest: hash(code) };
    if (action === "invite") {
      check(
        db.teams.includes(input.team) &&
          ["viewer", "operator"].includes(input.role),
        "팀과 역할을 확인하세요.",
      );
      Object.assign(r, {
        kind: "invite",
        team: input.team,
        role: input.role,
        expires: now + 86400000,
      });
    } else {
      const request = rows.find(
        (x) => x.kind === "forgot" && x.id === input.id,
      );
      const u = db.users.find(
        (x) => x.id === request?.user && x.login && !x.suspended,
      );
      check(u, "활성 로그인 계정을 선택하세요.");
      for (const prior of [...rows]) if (prior.user === u.id) remove(prior);
      Object.assign(r, {
        kind: "reset",
        team: u.team,
        user: u.id,
        login: u.login,
        epoch: u.epoch || 0,
        expires: now + 1800000,
      });
    }
    rows.push(r);
    audit(
      r,
      r.kind === "invite"
        ? "초대 링크 발급 · " + r.role
        : "비밀번호 복구 링크 발급",
    );
    return { code, kind: r.kind, expires: r.expires };
  } else if (action === "approve" || action === "cancel") {
    const r = rows.find((x) => x.id === input.id && x.kind !== "policy");
    check(r, "이미 처리되었거나 만료된 요청입니다.", 409);
    if (action === "approve") {
      check(
        r.kind === "pending" && !byLogin(r.login),
        "가입 신청을 확인하세요.",
        409,
      );
      add(r);
    } else audit(r, "신청 반려 또는 링크 취소 · " + r.kind);
    remove(r);
  } else check(false, "지원하지 않는 작업입니다.");
  return { ok: true };
}
