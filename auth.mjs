import fs from "node:fs";
import { createHmac, timingSafeEqual } from "node:crypto";
export function otpCode(key, step) {
  if (key.length !== 20) throw Error("관리자 OTP 키 형식 오류");
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", key).update(counter).digest();
  return String(
    (mac.readUInt32BE(mac.at(-1) & 15) & 0x7fffffff) % 1000000,
  ).padStart(6, "0");
}
import bcrypt from "bcryptjs";
import { token, hash } from "./fleet.mjs";
const tickets = new Map();
let pending = 0;
const sessions = new Map(),
  attempts = new Map();
const fallback = bcrypt.hashSync(token(), 11);
export function identify(db, auth) {
  if (!auth) return;
  if (auth === db.admin && !process.env.FLOW_ADMIN_OTP_FILE)
    return { role: "admin", name: "관리자" };
  const key = hash(auth),
    s = sessions.get(key);
  if (s && s.until <= Date.now()) sessions.delete(key);
  if (
    s?.admin &&
    s.until > Date.now() &&
    (!process.env.FLOW_ADMIN_OTP_FILE || s.mfa === true)
  )
    return { role: "admin", name: "관리자" };
  return db.users.find(
    (u) =>
      !u.suspended &&
      (u.role !== "admin" ||
        !process.env.FLOW_ADMIN_OTP_FILE ||
        s?.mfa === true) &&
      ((u.role !== "admin" && u.key === key) ||
        (u.id === sessions.get(key)?.id && (u.epoch || 0) === s.epoch)),
  );
}
export function logout(auth) {
  sessions.delete(hash(auth));
}
export function issueTicket() {
  const ticket = token();
  tickets.set(hash(ticket), {
    tries: 0,
    until: Date.now() + (process.env.FLOW_ADMIN_OTP_FILE ? 120000 : 30000),
  });
  return { ticket };
}
export async function checkOtp(sql, file, otp) {
  if (typeof otp !== "string" || !/^\d{6}$/.test(otp)) return false;
  const key = fs.readFileSync(file);
  const now = Math.floor(Date.now() / 30000);
  const step = [now, now - 1, now + 1].find((s) =>
    timingSafeEqual(Buffer.from(otpCode(key, s)), Buffer.from(otp)),
  );
  if (!step) return false;

  const accepted = await sql.query(
    "INSERT INTO admin_otp(singleton,last_step) VALUES(true,$1) ON CONFLICT(singleton) DO UPDATE SET last_step=excluded.last_step WHERE admin_otp.last_step<excluded.last_step",
    [step],
  );
  return accepted.rowCount === 1;
}
export async function exchange(ticket, send, otp, sql) {
  const k = hash(typeof ticket === "string" ? ticket : "");
  const t = tickets.get(k);
  if (!t || t.until <= Date.now())
    return send({ error: "관리자 접속권이 만료되었습니다." }, 401);
  const file = process.env.FLOW_ADMIN_OTP_FILE;
  if (file) {
    if (otp === undefined) return send({ mfa: true });
    const fail = () =>
      send({ error: "인증번호가 잘못되었거나 이미 사용되었습니다." }, 401);
    if (++t.tries >= 3) tickets.delete(k);
    if (typeof otp !== "string" || !/^\d{6}$/.test(otp)) return fail();
    if (!(await checkOtp(sql, file, otp))) return fail();
  }
  tickets.delete(k);
  const secret = token();
  sessions.set(hash(secret), {
    admin: true,
    mfa: !!file,
    until: Date.now() + 8 * 3600000,
  });
  return send({ secret });
}
export function revokeAdmins() {
  tickets.clear();
  for (const [key, s] of sessions)
    if (s.admin || s.namedAdmin) sessions.delete(key);
}
export async function login(db, input, send, sql) {
  if (
    pending >= 4 ||
    (attempts.size >= 4096 &&
      !attempts.has(String(input.login).trim().toLowerCase()))
  )
    return send({ error: "잠시 후 다시 시도하세요." }, 429);
  if (typeof input.login !== "string" || input.login.length > 64)
    return send({}, 400);
  pending++;
  try {
    return await verify(db, input, send, sql);
  } finally {
    pending--;
  }
}
async function verify(db, { login, password, otp }, send, sql) {
  const name = String(login).trim().toLowerCase();
  const a = attempts.get(name) || { count: 0, until: Date.now() + 60000 };
  if (a.until < Date.now()) {
    a.count = 0;
    a.until = Date.now() + 60000;
  }
  if (++a.count > 6) return send({ error: "잠시 후 다시 시도하세요." }, 429);
  attempts.set(name, a);
  const user = db.users.find((u) => u.login === name);
  if (
    typeof password !== "string" ||
    Buffer.byteLength(password) > 72 ||
    !(await bcrypt.compare(password, user?.passwordHash || fallback)) ||
    user?.suspended ||
    !user?.passwordHash
  )
    return send({ error: "아이디 또는 비밀번호를 확인하세요." }, 401);
  const namedAdmin = user.role === "admin";
  const file = process.env.FLOW_ADMIN_OTP_FILE;
  if (namedAdmin && file) {
    if (otp === undefined) return send({ mfa: true });
    if (
      typeof otp !== "string" ||
      !/^\d{6}$/.test(otp) ||
      !(await checkOtp(sql, file, otp))
    )
      return send(
        { error: "인증번호가 잘못되었거나 이미 사용되었습니다." },
        401,
      );
  }
  attempts.delete(name);
  const secret = token();
  sessions.set(hash(secret), {
    id: user.id,
    namedAdmin,
    mfa: namedAdmin && !!file,
    epoch: user.epoch || 0,
    until: Date.now() + 8 * 3600000,
  });
  send({ secret });
}
function requireValue(value, message, code = 400) {
  if (!value) throw Object.assign(Error(message), { code });
}
export async function memberCommand(db, actor, route, input) {
  const self = route === "/password";
  requireValue(
    self || actor.role === "admin",
    "관리자 권한이 필요합니다.",
    403,
  );
  const u = db.users.find((x) => x.id === (self ? actor.id : input.id));
  requireValue(u, "사용자가 없습니다.", 404);
  requireValue(
    u.role !== "admin" ||
      self ||
      ["/reset-password", "/end-sessions"].includes(route),
    "관리자 역할과 상태는 변경할 수 없습니다.",
    403,
  );
  let event;
  if (self || route === "/reset-password") {
    requireValue(u.login && u.passwordHash, "비밀번호 계정만 지원합니다.");
    if (self)
      requireValue(
        typeof input.current === "string" &&
          (await bcrypt.compare(input.current, u.passwordHash)),
        "기존 비밀번호를 확인하세요.",
        403,
      );
    requireValue(
      typeof input.password === "string" &&
        input.password.length >= 12 &&
        Buffer.byteLength(input.password) <= 72,
      "비밀번호는 12자 이상, 72바이트 이하여야 합니다.",
    );
    u.passwordHash = await bcrypt.hash(input.password, 11);
    event = self ? "비밀번호 변경" : "비밀번호 재설정";
  } else if (route === "/member") {
    requireValue(
      ["operator", "viewer"].includes(input.role),
      "역할을 선택하세요.",
    );
    requireValue(
      !input.project ||
        db.projects.some((p) => p.team === u.team && p.name === input.project),
      "프로젝트가 없습니다.",
    );
    requireValue(
      typeof input.name === "string" &&
        input.name.trim() &&
        input.name.length <= 64,
      "이름을 확인하세요.",
    );
    u.name = input.name.trim();
    u.role = input.role;
    u.project = input.project || null;
    event = "권한 변경 · " + u.role + " / " + (u.project || "팀 전체");
  } else if (route === "/suspend") {
    requireValue(typeof input.suspended === "boolean", "상태를 지정하세요.");
    u.suspended = input.suspended;
    event = u.suspended ? "계정 정지" : "계정 재활성화";
  } else {
    requireValue(
      route === "/end-sessions" && u.login,
      "지원하지 않는 요청입니다.",
    );
    event = "세션 종료";
  }
  u.epoch = (u.epoch || 0) + 1;
  db.audit.unshift({
    team: u.team,
    actor: actor.name,
    name: u.name,
    event,
    time: Date.now(),
  });
  return { ok: true };
}

setInterval(() => {
  const now = Date.now();
  for (const m of [sessions, attempts, tickets])
    for (const [key, x] of m) if (x.until <= now) m.delete(key);
}, 60000).unref();

export async function restoreSessions(sql) {
  await sql.query("DELETE FROM shared_sessions WHERE expires<=$1", [
    Date.now(),
  ]);
  for (const { key_hash, payload } of (
    await sql.query("SELECT key_hash,payload FROM shared_sessions")
  ).rows)
    sessions.set(key_hash, payload);
}
export async function persistSession(sql, secret) {
  const k = hash(secret),
    s = sessions.get(k);
  if (s)
    await sql.query("INSERT INTO shared_sessions VALUES($1,$2,$3)", [
      k,
      s,
      s.until,
    ]);
}
