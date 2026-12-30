import { tr, locale } from "./i18n.mjs";
import React, { useState, useEffect } from "react";
import { Layers3, UserPlus, ShieldCheck, KeyRound } from "lucide-react";
import { useAsk } from "./dialogs";
import "./access.css";

const titles = {
  login: "로그인",
  signup: "회원가입",
  forgot: "비밀번호 찾기",
  reset: "새 비밀번호 설정",
  setup: "최초 관리자 계정 생성",
};
const policies = {
  invite: "초대 전용",
  approval: "관리자 승인",
  public: "공개 가입",
};
const kinds = {
  pending: "가입 신청",
  forgot: "비밀번호 찾기",
  reset: "재설정 링크",
  invite: "초대 링크",
};
const roles = { viewer: "조회자", operator: "운영자", admin: "관리자" };
export function AccessScreen({
  api,
  themeToggle,
  message,
  ticket,
  mfa,
  link,
  setup = false,
  created = false,
  refresh,
}) {
  const [page, setPage] = useState(
    setup
      ? "setup"
      : link?.kind === "invite"
        ? "signup"
        : link
          ? "reset"
          : mfa
            ? "login"
            : "loading",
  );
  const [config, setConfig] = useState(null),
    [notice, notify] = useState(
      created ? "관리자 계정을 생성했습니다. 로그인하세요." : "",
    ),
    [error, fail] = useState(message),
    [busy, setBusy] = useState(false),
    [otp, setOtp] = useState(mfa);
  useEffect(() => {
    api("access", { action: "status" })
      .then((status) => {
        setConfig(status);
        if (page === "loading") {
          setPage(status.firstRun ? "setup" : "login");
          if (status.firstRun && status.otp) setOtp(true);
        }
      })
      .catch((e) => {
        fail(e.message);
        if (page === "loading") setPage("login");
      });
  }, []);
  const creating = page === "setup" || page === "signup",
    password = page !== "forgot" && !mfa;
  const go = (p, msg = "") => {
    setPage(p);
    notify(msg);
    fail("");
    setOtp(false);
  };
  async function submit(e) {
    e.preventDefault();
    const form = Object.fromEntries(new FormData(e.currentTarget));
    if (form.confirm !== undefined && form.confirm !== form.password) {
      fail(tr("비밀번호가 일치하지 않습니다."));
      return;
    }
    delete form.confirm;
    setBusy(true);
    fail("");
    notify("");
    try {
      if (page === "login") {
        const result = await api(
          mfa ? "exchange" : "login",
          mfa ? { ticket, otp: form.otp } : form,
        );
        if (result.mfa) {
          setOtp(true);
          return;
        }
        sessionStorage.setItem("key", result.secret);
        await refresh();
      } else if (page === "setup") {
        await api(setup ? "accounts" : "access", {
          action: setup ? "setup" : "bootstrap",
          ...form,
        });
        if (setup) await api("logout").catch(() => {});
        sessionStorage.removeItem("key");
        location.replace("/?created=1");
      } else {
        const invite = form.invitation
          ?.trim()
          .match(/(?:^|#invite=)([a-f0-9]{48})$/)?.[1];
        if (form.invitation && !invite)
          throw Error(tr("초대 링크 또는 48자리 코드를 확인하세요."));
        delete form.invitation;
        const result = await api("access", {
          ...form,
          action: page,
          code: page === "reset" || onInvite ? link?.code : invite,
        });
        go(
          "login",
          page === "forgot"
            ? "등록된 계정이면 관리자에게 복구 요청이 전달됩니다. 본인 확인 후 재설정 링크를 받으세요."
            : page === "reset"
              ? "비밀번호가 변경되었습니다. 다시 로그인하세요."
              : result.pending
                ? "가입 신청을 보냈습니다. 관리자 승인 후 로그인하세요."
                : "계정이 생성되었습니다. 로그인하세요.",
        );
      }
    } catch (e) {
      if (page === "setup" && !setup && e.status === 409) {
        const current = await api("access", { action: "status" }).catch(
          () => null,
        );
        if (current && !current.firstRun) {
          setConfig(current);
          go("login", "계정이 이미 생성되었습니다. 로그인하세요.");
          return;
        }
      }
      fail(e.message);
    } finally {
      setBusy(false);
    }
  }
  if (page === "loading")
    return (
      <main aria-busy="true">
        <article className="auth-panel">{tr("계정 설정 확인 중…")}</article>
      </main>
    );
  const onInvite = page === "signup" && link?.kind === "invite";
  return (
    <main>
      <article
        className={
          "auth-panel access-panel" + (page === "setup" ? " setup-panel" : "")
        }
      >
        {themeToggle}
        <h1>
          <Layers3 color="var(--ui-accent)" /> Flow Platform
        </h1>
        {page === "setup" ? (
          <div className="first-admin">
            <h2>
              <ShieldCheck size={21} aria-hidden="true" />{tr(" 최초 관리자 계정 생성")}</h2>
            <p>{tr("이 계정은 모든 팀과 장치, 사용자 권한을 관리합니다. 계정 생성 후 등록한 아이디로 로그인하세요.")}</p>
          </div>
        ) : (
          page !== "login" && <h2>{onInvite ? tr("초대 수락") : tr(titles[page])}</h2>
        )}
        {page === "forgot" && (
          <p>{tr("아이디를 입력하면 관리자에게 비밀번호 재설정을 요청합니다.")}</p>
        )}
        {page === "signup" && (
          <p>
            {onInvite
              ? tr("초대받은 팀에 사용할 계정을 만드세요.")
              : config?.mode === "invite"
                ? tr("관리자가 발급한 초대 링크 또는 코드를 입력하세요.")
                : config?.mode === "approval"
                  ? tr("승인 후 조회자로 로그인할 수 있습니다.")
                  : tr("기본 권한은 조회자입니다.")}
          </p>
        )}
        {notice && (
          <p role="status" className="access-note">
            {tr(notice)}
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {tr(error)}
          </p>
        )}
        <form key={page} onSubmit={submit}>
          {page === "signup" && !onInvite && config?.mode === "invite" && (
            <label>{tr("초대 링크 또는 코드")}<input
                required
                name="invitation"
                autoComplete="off"
                placeholder={tr("초대 링크를 붙여넣으세요")}
              />
            </label>
          )}
          {creating && (
            <label>{tr("표시 이름")}<input name="name" autoComplete="name" required maxLength={64} />
            </label>
          )}
          {!mfa && page !== "reset" && (
            <label>{tr("아이디")}<input
                name="login"
                required
                maxLength={64}
                autoComplete="username"
              />
            </label>
          )}
          {password && (
            <label>
              {page === "reset" ? tr("새 비밀번호") : tr("비밀번호")}
              <input
                name="password"
                type="password"
                required
                minLength={page === "login" ? 1 : 12}
                autoComplete={
                  page === "login" ? "current-password" : "new-password"
                }
              />
            </label>
          )}
          {password && page !== "login" && (
            <>
              <small>{tr("12자 이상, UTF-8 기준 72바이트 이하")}</small>
              <label>{tr("비밀번호 확인")}<input
                  name="confirm"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                />
              </label>
            </>
          )}
          {otp && (
            <label>{tr("관리자 인증번호")}<input
                autoFocus
                name="otp"
                autoComplete="one-time-code"
                inputMode="numeric"
                required
                pattern="[0-9]{6}"
                placeholder={tr("인증 앱의 6자리 번호")}
              />
            </label>
          )}
          <button className="ts-button" disabled={busy}>
            {busy
              ? tr("처리 중…")
              : page === "forgot"
                ? tr("복구 요청")
                : onInvite
                  ? tr("초대 수락")
                  : page === "setup"
                    ? tr("관리자 계정 생성")
                    : tr(titles[page])}
          </button>
        </form>
        {!mfa && page !== "setup" && (
          <div className="row access-actions">
            {page === "login" ? (
              <>
                <button
                  className="link"
                  disabled={busy}
                  onClick={() => go("forgot")}
                >{tr("비밀번호 찾기")}</button>
                {config && (
                  <button
                    className="link"
                    disabled={busy}
                    onClick={() => go("signup")}
                  >{tr("회원가입")}</button>
                )}
              </>
            ) : (
              <button
                className="link"
                disabled={busy}
                onClick={() => go("login")}
              >{tr("로그인으로 돌아가기")}</button>
            )}
          </div>
        )}
        {page === "login" && !mfa && config?.setup && !config.firstRun && (
          <div className="setup-hint">
            <strong>
              <ShieldCheck size={17} />{tr(" 최초 관리자 설정")}</strong>
            <p>{tr("서버의 프로젝트 폴더에서 아래 명령을 실행하면 관리자 생성 화면이 열립니다.")}</p>
            <code>npm run setup</code>
          </div>
        )}
        {setup && <a href="/">{tr("관리 콘솔로 돌아가기")}</a>}
      </article>
    </main>
  );
}

export function AccessManagement({ data, scope, run, busy, U }) {
  const ask = useAsk();
  const { mode, team, requests, setup, otp } = data.access;
  const list = requests.filter((r) => r.team === scope);
  function issue(body) {
    run("accounts", body, ({ kind, code, expires }) =>
      U({
        title: kinds[kind],
        value: location.origin + "/?access=1#" + kind + "=" + code,
        note:
          new Date(expires).toLocaleString(locale()) +
          "까지 한 번만 사용할 수 있습니다. 본인 확인 후 안전하게 전달하세요.",
      }),
    );
  }
  return (
    <article className="access-admin">
      <div className="row">
        <h2>
          <ShieldCheck size={19} />{tr(" 가입 및 보안")}</h2>
        <small>{tr("관리자 OTP · ")}{otp ? tr("사용 중") : tr("미설정")}</small>
      </div>
      {setup && (
        <p className="access-note">
          <a href="/?setup=1">{tr("최초 관리자 계정 만들기")}</a>
        </p>
      )}
      <div className="two">
        <form
          key={mode + team}
          onSubmit={async (e) => {
            e.preventDefault();
            const fields = Object.fromEntries(new FormData(e.currentTarget));
            if (
              await ask(
                tr("가입 정책 변경"),
                tr("서버 전체에 적용됩니다. 일반 가입자는 지정한 팀의 모든 프로젝트를 조회할 수 있습니다."),
                tr("정책 저장"),
                fields.mode === "public",
                [
                  ["정책", policies[fields.mode]],
                  ["가입 팀", fields.team],
                ],
              )
            )
              run("accounts", { action: "policy", ...fields });
          }}
        >
          <label>{tr("회원가입 정책")}<select name="mode" defaultValue={mode}>
              {Object.entries(policies).map(([k, v]) => (
                <option key={k} value={k}>
                  {tr(v)}
                </option>
              ))}
            </select>
          </label>
          <label>{tr("일반 가입 대상 팀")}<select name="team" defaultValue={team}>
              {data.teams.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <button disabled={busy}>{tr("가입 정책 저장")}</button>
        </form>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const role = new FormData(e.currentTarget).get("role");
            if (
              await ask(
                tr("초대 링크 발급"),
                role === "operator"
                  ? tr("운영자는 원격으로 코드를 배포할 수 있습니다.")
                  : tr("링크를 받은 사람이 이 팀의 조회자로 가입할 수 있습니다."),
                tr("발급"),
                role === "operator",
                [
                  ["팀", scope],
                  ["역할", tr(roles[role])],
                ],
              )
            )
              issue({ action: "invite", role, team: scope });
          }}
        >
          <label>{tr("초대 역할")}<select name="role">
              <option value="viewer">{tr("조회자")}</option>
              <option value="operator">{tr("운영자")}</option>
            </select>
          </label>
          <p>{scope}{tr(" · 24시간 유효 · 한 번만 사용")}</p>
          <button className="ts-button" disabled={busy}>
            <UserPlus size={16} />{tr(" 초대 링크 발급")}</button>
        </form>
      </div>
      <h3>{tr("가입 및 복구 요청 · ")}{list.length}</h3>
      {!list.length && (
        <small>{tr("대기 중인 신청이나 발급된 링크가 없습니다.")}</small>
      )}
      {list.map((r) => (
        <div key={r.id} className="line row">
          <div>
            <b>{tr(kinds[r.kind])}</b> ·{" "}
            {[r.name, r.login, tr(roles[r.role])].filter(Boolean).join(" · ")}
            <br />
            <small>{new Date(r.expires).toLocaleString(locale())}{tr(" 만료")}</small>
          </div>
          <div className="row">
            {r.kind === "pending" && (
              <button
                disabled={busy}
                className="ts-button"
                onClick={async () => {
                  if (
                    await ask(
                      tr("가입 승인"),
                      r.login +
                        tr(" 계정에 ") +
                        scope +
                        tr(" 팀 조회 권한을 부여합니다."),
                      tr("승인"),
                    )
                  )
                    run("accounts", { action: "approve", id: r.id });
                }}
              >{tr("승인")}</button>
            )}
            {r.kind === "forgot" && (
              <button
                disabled={busy}
                onClick={async () => {
                  if (
                    await ask(
                      tr("복구 링크 발급"),
                      r.login +
                        tr(" 사용자의 신원을 별도로 확인한 뒤 본인에게만 링크를 전달하세요. 링크 사용 시 기존 로그인 세션이 종료됩니다."),
                      tr("발급"),
                      true,
                    )
                  )
                    issue({ action: "issue-reset", id: r.id });
                }}
              >
                <KeyRound size={16} />{tr(" 복구 링크 발급")}</button>
            )}
            <button
              disabled={busy}
              onClick={async () => {
                if (
                  await ask(
                    tr("요청 취소"),
                    tr(kinds[r.kind]) + tr(" 항목을 취소합니다."),
                    tr("취소 확정"),
                    true,
                  )
                )
                  run("accounts", { action: "cancel", id: r.id });
              }}
            >
              {["forgot", "pending"].includes(r.kind) ? tr("반려") : tr("링크 취소")}
            </button>
          </div>
        </div>
      ))}
    </article>
  );
}
