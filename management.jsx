import { tr, locale } from "./i18n.mjs";
import { Empty } from "./console-ui";
import { useAsk } from "./dialogs";
import React, { useState } from "react";
import { CalendarClock, KeyRound, UserCog, UsersRound } from "lucide-react";
const role = { viewer: "조회자", operator: "운영자", admin: "관리자" };
export function Members({ data, scope, run, busy, U }) {
  const ask = useAsk();
  const [q, Q] = useState("");
  const items = data.users.filter(
    (u) =>
      u.team === scope &&
      [u.name, u.login, u.project]
        .join(" ")
        .toLowerCase()
        .includes(q.toLowerCase()),
  );
  return (
    <article>
      <div className="row">
        <h2>
          <UsersRound size={20} />{tr(" 팀 구성원 · ")}{items.length}
        </h2>
        <div className="row">
          <button onClick={() => U("team")}>{tr("새 팀")}</button>
          <button onClick={() => U("invite")}>{tr("접근 키 발급")}</button>
          <button className="ts-button" onClick={() => U("account")}>{tr("사용자 추가")}</button>
        </div>
      </div>
      <input
        type="search"
        placeholder={tr("이름, 아이디, 프로젝트 검색")}
        value={q}
        onChange={(e) => Q(e.target.value)}
      />
      {!items.length && (
        <Empty
          title={q ? tr("검색 결과가 없습니다") : tr("표시할 구성원이 없습니다")}
          reset={q ? () => Q("") : undefined}
        />
      )}
      {items.map((u) => (
        <details key={u.id + ":" + (u.epoch || 0)} className="line">
          <summary>
            <b>{u.name}</b> · {u.login || tr("접근 키")} · {tr(role[u.role])} ·{" "}
            {u.project || tr("팀 전체")} ·{" "}
            <span
              className={"outcome " + (u.suspended ? "offline" : "success")}
            >
              {u.suspended ? tr("정지") : tr("활성")}
            </span>
          </summary>
          {u.role === "admin" ? (
            <div className="row">
              <small>{tr("모든 팀 관리 권한 · 역할 변경 및 삭제 보호")}</small>
              <button onClick={() => U({ passwordFor: u })}>{tr("비밀번호 재설정")}</button>
            </div>
          ) : (
            <div className="two">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  run("member", {
                    id: u.id,
                    ...Object.fromEntries(new FormData(e.target)),
                  });
                }}
              >
                <label>{tr("표시 이름")}<input
                    required
                    maxLength={64}
                    name="name"
                    defaultValue={u.name}
                  />
                </label>
                <label>{tr("역할")}<select name="role" defaultValue={u.role}>
                    <option value="viewer">{tr("조회자")}</option>
                    <option value="operator">{tr("운영자 · 원격 코드 실행 가능")}</option>
                  </select>
                </label>
                <label>{tr("접근 범위")}<select name="project" defaultValue={u.project || ""}>
                    <option value="">{tr("팀 전체")}</option>
                    {data.projects
                      .filter((p) => p.team === scope)
                      .map((p) => (
                        <option key={p.name}>{p.name}</option>
                      ))}
                  </select>
                </label>
                <button disabled={busy} className="ts-button">
                  <UserCog size={17} />{tr(" 권한 저장")}</button>
              </form>
              <aside>
                <h3>{tr("접근 관리")}</h3>
                <p>{tr("권한 변경과 정지 시 현재 로그인 세션이 종료됩니다.")}</p>
                <div className="row">
                  {u.login && (
                    <>
                      <button
                        disabled={busy}
                        onClick={() => run("end-sessions", { id: u.id })}
                      >{tr("세션 종료")}</button>
                      <button onClick={() => U({ passwordFor: u })}>{tr("비밀번호 재설정")}</button>
                    </>
                  )}
                  <button
                    disabled={busy}
                    onClick={async () =>
                      (await ask(
                        u.suspended ? tr("계정 재활성화") : tr("계정 정지"),
                        u.name +
                          tr(" 계정의 접근을 ") +
                          (u.suspended ? tr("허용합니다.") : tr("중지합니다.")),
                        u.suspended ? tr("재활성화") : tr("계정 정지"),
                        !u.suspended,
                      )) &&
                      run("suspend", { id: u.id, suspended: !u.suspended })
                    }
                  >
                    {u.suspended ? tr("재활성화") : tr("계정 정지")}
                  </button>
                  <button
                    className="danger"
                    disabled={busy}
                    onClick={async () =>
                      (await ask(
                        tr("접근 권한 영구 폐기"),
                        u.name +
                          tr("의 접근 권한을 영구 폐기합니다. 이 작업은 되돌릴 수 없습니다."),
                        tr("영구 폐기"),
                        true,
                      )) && run("revoke", { id: u.id })
                    }
                  >{tr("영구 폐기")}</button>
                </div>
              </aside>
            </div>
          )}
        </details>
      ))}
      <details className="line">
        <summary>{tr("서버 관리자 보안")}</summary>
        <p>{tr("관리자 키를 교체하면 모든 팀의 관리자 접속권과 세션이 종료됩니다. 이 서버에서 npm run open으로 다시 접속하세요.")}</p>
        <button
          disabled={busy}
          onClick={async () =>
            (await ask(
              tr("관리자 키 교체"),
              tr("현재 탭을 포함한 모든 관리자 세션이 종료됩니다."),
              tr("키 교체"),
              true,
            )) && run("rotate-admin", {})
          }
        >{tr("관리자 키 교체")}</button>
      </details>
    </article>
  );
}
export function PasswordForm({ modal, busy, run, setError }) {
  const member = modal.passwordFor;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(e.target));
        if (f.password !== f.repeat)
          return setError(tr("비밀번호가 일치하지 않습니다."));
        run(member ? "reset-password" : "password", {
          id: member?.id,
          current: f.current,
          password: f.password,
        });
      }}
    >
      <h2>
        <KeyRound size={18} />
        {member ? member.name + tr(" · 재설정") : tr("비밀번호 변경")}
      </h2>
      {!member && (
        <label>{tr("현재 비밀번호")}<input
            type="password"
            required
            name="current"
            autoComplete="current-password"
          />
        </label>
      )}
      <label>{tr("새 비밀번호 · 12자 이상")}<input
          type="password"
          required
          minLength={12}
          name="password"
          autoComplete="new-password"
        />
      </label>
      <label>{tr("비밀번호 확인")}<input
          type="password"
          required
          name="repeat"
          autoComplete="new-password"
        />
      </label>
      <small>{tr("저장하면 이 계정의 모든 세션이 종료됩니다.")}</small>
      <button disabled={busy} className="ts-button">{tr("저장")}</button>
    </form>
  );
}
export function Jobs({ data, scope, busy, run }) {
  const ask = useAsk();
  const [filter, S] = useState("all");
  const names = {
    all: "전체",
    pending: "예약 대기",
    submitted: "요청 전달",
    blocked: "실행 차단",
    cancelled: "취소",
  };
  const rows = data.jobs
    .filter(
      (j) => j.team === scope && (filter === "all" || filter === j.status),
    )
    .sort((a, b) =>
      a.status === b.status && a.status === "pending"
        ? a.due - b.due
        : Number(b.status === "pending") - Number(a.status === "pending") ||
          b.due - a.due,
    );
  return (
    <article>
      <div className="row">
        <h2>
          <CalendarClock size={20} />{tr(" 배포 예약 · ")}{rows.length}{tr("건")}</h2>
        <select
          aria-label={tr("예약 상태")}
          value={filter}
          onChange={(e) => S(e.target.value)}
        >
          {Object.entries(names).map(([k, v]) => (
            <option key={k} value={k}>
              {tr(v)}
            </option>
          ))}
        </select>
      </div>
      <p>{tr("플로우에서 대상과 실행 시각을 지정하세요. 요청 전달 후에는 장치 상세에서 적용 버전을 확인하세요.")}</p>
      {rows.map((j) => (
        <div key={j.id} className="line row">
          <div>
            <b>
              {j.app} / {j.name}
            </b>
            <p>
              {new Date(j.due).toLocaleString(locale())} · {j.actor}
            </p>
          </div>
          <div>
            <span className={"outcome " + j.status}>{tr(names[j.status])}</span>
            <p>{j.result}</p>
          </div>
          {j.status === "pending" &&
            (data.role === "admin" || data.memberId === j.owner) && (
              <button
                disabled={busy}
                onClick={async () =>
                  (await ask(
                    tr("배포 예약 취소"),
                    tr("예약된 배포를 취소하시겠습니까?"),
                    tr("예약 취소"),
                    true,
                  )) && run("cancel", { id: j.id })
                }
              >{tr("예약 취소")}</button>
            )}
        </div>
      ))}
      {!rows.length && (
        <Empty
          title={tr("해당하는 예약이 없습니다")}
          reset={filter !== "all" ? () => S("all") : undefined}
        />
      )}
    </article>
  );
}
