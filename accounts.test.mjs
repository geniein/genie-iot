import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { testAdmin } from "./test-admin.mjs";
import { token, hash } from "./fleet.mjs";
import { connect } from "./storage.mjs";
import { otpCode } from "./auth.mjs";
test("M25.5 관리자 설정, 초대, 승인, 복구, OTP 및 재시작", async (t) => {
  const env = {
    ...process.env,
    PORT: "43181",
    STATE: fs.mkdtempSync(".state-test-"),
  };
  const url = "http://127.0.0.1:" + env.PORT + "/";
  const schema = "flow_" + hash(path.resolve(env.STATE)).slice(0, 20);
  const db = await connect();
  let server, browser, admin;
  const start = async () => {
    server = spawn(process.execPath, ["server.mjs"], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    admin = await testAdmin(server, env);
  };
  const stop = async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      server.kill();
      await once(server, "exit");
    }
  };
  t.after(async () => {
    await browser?.close();
    await stop();
    await db.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    await db.end();
    fs.rmSync(env.STATE, { recursive: true, force: true });
  });
  await start();
  const call = async (route, data = {}, secret = "", status = 200) => {
    const res = await fetch(url + route, {
      method: "POST",
      headers: secret ? { Authorization: "Bearer " + secret } : {},
      body: JSON.stringify(data),
    });
    const r = await res.json();
    assert.equal(res.status, status, route + " " + (r.error || ""));
    return r;
  };
  const owner = { name: "관리자", login: "owner", password: token() };
  const user = { name: "신청자", login: "member", password: token() };
  const signup = { ...user, action: "signup", role: "admin" };
  const access = (data, status = 200) => call("access", data, "", status);
  assert.equal((await access({ action: "status" })).mode, "invite");
  await access(signup, 403);
  await access({ action: "setup", ...owner }, 403);
  await call("accounts", { action: "setup", ...owner }, "", 401);
  browser = await chromium.launch({ channel: "chrome" });
  const p = await browser.newPage();
  p.setDefaultTimeout(6000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  assert.equal((await access({ action: "status" })).firstRun, true);
  await access({ action: "bootstrap", ...owner }, 403);
  await p.goto(url.replace("127.0.0.1", "localhost"));
  await p.getByRole("heading", { name: "최초 관리자 계정 생성" }).waitFor();
  assert.equal(
    await p.getByRole("button", { name: "로그인", exact: true }).count(),
    0,
  );
  const other = await browser.newPage();
  await other.goto(url);
  await other.getByRole("heading", { name: "최초 관리자 계정 생성" }).waitFor();
  async function fill(page, data) {
    for (const [name, value] of Object.entries(data))
      await page.locator("input[name=" + name + "]").fill(value);
  }
  await fill(p, { ...owner, confirm: owner.password });
  await p.getByRole("button", { name: "관리자 계정 생성" }).click();
  await p.getByRole("button", { name: "로그인", exact: true }).waitFor();
  await fill(other, { ...owner, login: "duplicate", confirm: owner.password });
  await other.getByRole("button", { name: "관리자 계정 생성" }).click();
  await other.getByRole("button", { name: "로그인", exact: true }).waitFor();
  assert.equal((await access({ action: "status" })).firstRun, false);
  await p.reload();
  await fill(p, { login: owner.login, password: owner.password });
  await p.getByRole("button", { name: "로그인", exact: true }).click();
  await p.locator("nav").getByText("팀 관리", { exact: true }).click();
  await p.getByText("가입 및 보안", { exact: true }).waitFor();
  const key = await p.evaluate(() => sessionStorage.getItem("key"));
  const manage = (action, data = {}, status = 200) =>
    call("accounts", { action, ...data }, key, status);
  const overview = () => call("overview", {}, key);
  const first = await overview(),
    team = first.teams[0];
  assert.equal(first.role, "admin");
  assert.equal(first.users.length, 1);
  await manage("setup", owner, 409);
  await call("revoke", { id: first.memberId }, key, 403);
  await manage("invite", { team, role: "admin" }, 400);
  await p.locator('.access-admin select[name="role"]').selectOption("operator");
  await p.getByRole("button", { name: "초대 링크 발급", exact: true }).click();
  await p.click("[data-confirm]");
  const address = await p.locator("#cmd").inputValue();
  assert.ok(address.startsWith(url + "?access=1#invite="));
  const invite = { code: address.split("#invite=")[1] };
  await p.click("#close");
  assert.ok(!JSON.stringify(await overview()).includes(invite.code));
  const invitee = await browser.newPage({
    viewport: { width: 390, height: 844 },
  });
  invitee.setDefaultTimeout(6000);
  await invitee.goto(address);
  await fill(invitee, { ...user, confirm: user.password });
  await invitee.getByRole("button", { name: "초대 수락" }).click();
  await invitee.getByRole("status").waitFor();
  assert.equal(invitee.url(), url);
  await access({ ...signup, login: "other", code: invite.code }, 410);
  const session = (await call("login", user)).secret;
  assert.equal((await call("overview", {}, session)).role, "operator");
  await call(
    "accounts",
    { action: "policy", team, mode: "public" },
    session,
    403,
  );
  await manage("policy", { team, mode: "approval" });
  const pending = { ...signup, login: "pending" };
  assert.equal((await access(pending)).pending, true);
  await call("login", pending, "", 401);
  const req = (await overview()).access.requests.find(
    (x) => x.kind === "pending",
  );
  assert.ok(!req.passwordHash);
  await manage("approve", { id: req.id });
  const viewer = (await call("login", pending)).secret;
  assert.equal((await call("overview", {}, viewer)).role, "viewer");
  await manage("policy", { team, mode: "public" });
  await access({ ...signup, login: "public" });
  assert.equal(
    (await overview()).users.find((x) => x.login === "public").role,
    "viewer",
  );
  await invitee.getByRole("button", { name: "비밀번호 찾기" }).click();
  await fill(invitee, { login: user.login });
  await invitee.getByRole("button", { name: "복구 요청" }).click();
  await invitee.getByRole("status").waitFor();
  const request = (await overview()).access.requests.find(
    (x) => x.kind === "forgot",
  );
  const reset = await manage("issue-reset", { id: request.id });
  const password = token();
  await invitee.goto(url + "?access=1#reset=" + reset.code);
  await fill(invitee, { password, confirm: password });
  await invitee.getByRole("button", { name: "새 비밀번호 설정" }).click();
  await invitee.getByRole("status").waitFor();
  await access({ action: "reset", code: reset.code, password }, 410);
  await call("overview", {}, session, 401);
  await call("login", user, "", 401);
  await call("login", { login: user.login, password });
  const persistent = await manage("invite", { team, role: "viewer" });
  const rows = (
    await db.query("select data from " + schema + ".access_requests")
  ).rows;
  assert.ok(!JSON.stringify(rows).includes(persistent.code));
  await stop();
  env.FLOW_ADMIN_OTP_FILE = path.join(env.STATE, "otp");
  const otpKey = Buffer.from(token().slice(0, 20));
  fs.writeFileSync(env.FLOW_ADMIN_OTP_FILE, otpKey);
  await start();
  assert.equal((await access({ action: "status" })).setup, false);
  assert.equal((await access({ action: "status" })).firstRun, false);
  assert.equal((await call("login", owner)).mfa, true);
  await call("login", { ...owner, otp: "invalid" }, "", 401);
  const otp = otpCode(otpKey, Math.floor(Date.now() / 30000));
  const second = await call("login", { ...owner, otp });
  assert.equal((await call("overview", {}, second.secret)).role, "admin");
  await call("login", { ...owner, otp }, "", 401);
  await access({ ...signup, code: persistent.code, login: "another" });
  assert.deepEqual(errors, []);
});
