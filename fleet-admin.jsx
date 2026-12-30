import { tr } from "./i18n.mjs";
import { SetupKey } from "./provision.jsx";
import React, { useState } from "react";
import { ShieldCheck, Layers, KeyRound } from "lucide-react";
import { useAsk } from "./dialogs";
export function FleetAdmin({ data, devices, scope, run, busy, fmt }) {
  const ask = useAsk();
  const [tickets, show] = useState([]),
    [names, edit] = useState(""),
    [group, choose] = useState(""),
    [policy, setPolicy] = useState(""),
    [filter, search] = useState("");
  const send = (action, args, cb) =>
    run("fleet-admin", { team: scope, action, ...args }, cb);
  const templates = data.catalog.filter(
    (x) => x.team === scope && x.kind === "recovery-template",
  );
  const current = templates.find((x) => x.id === policy) || templates[0];
  const eligible = devices.filter(
    (x) => !x.disabled && !x.pendingApproval && !x.monitorOnly,
  );
  const key = (d) => JSON.stringify([d.app, d.group]);
  const groups = [...new Set(eligible.map(key))];
  const selected = eligible.filter(
    (d) => key(d) === (groups.includes(group) ? group : groups[0]),
  );
  const now = data.serverTime;
  const issued = tickets.filter(
    (t) =>
      t.expires > now &&
      data.catalog.some((c) => c.id === t.id && !c.used && !c.revoked),
  );
  const rows = names
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const valid =
    rows.length > 0 &&
    rows.length <= 100 &&
    new Set(rows).size === rows.length &&
    rows.every((n) => n.length <= 64);
  const certs = devices
    .filter((d) => !d.hosted && !d.monitorOnly && !d.disabled)
    .sort((a, b) => (a.identity?.expires || 0) - (b.identity?.expires || 0));
  const risk = (d) => !d.identity || d.identity.expires - now <= 14 * 86400000;
  return (
    <>
      <article className="fleet-box">
        <h2>
          <KeyRound size={19} />{tr(" 일괄 등록")}</h2>
        <p>{tr("한 줄에 장치명 하나씩 입력하세요. 장치별 일회성 코드는 15분간 유효합니다.")}</p>
        {!data.pkiEnabled && (
          <p role="status">{tr("장치 인증기관을 먼저 설정하세요.")}</p>
        )}
        <form
          className="ops-form"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            if (
              valid &&
              (await ask(
                tr("등록 코드 발급"),
                f.get("app") +
                  " / " +
                  f.get("group") +
                  tr("에 등록할 장치 ") +
                  rows.length +
                  tr("대의 코드를 발급합니다."),
                tr("발급"),
              ))
            )
              send(
                "invites",
                { app: f.get("app"), group: f.get("group"), names: rows },
                (x) => {
                  show(x.tickets);
                  edit("");
                },
              );
          }}
        >
          <div className="fleet-pair">
            <label>{tr("프로젝트")}<input name="app" maxLength={64} required />
            </label>
            <label>{tr("그룹")}<input name="group" maxLength={64} required />
            </label>
          </div>
          <label>{tr("장치명")}<textarea
              rows={4}
              value={names}
              placeholder={"Line-A-01\nLine-A-02"}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
          <small>
            {rows.length}{tr(" / 100대")}{" "}
            {rows.length > 0 && !valid
              ? tr(" · 중복, 글자 수 또는 수량을 확인하세요.")
              : ""}
          </small>
          <button
            disabled={busy || !data.pkiEnabled || !valid || !!issued.length}
          >{tr("등록 코드 일괄 발급")}</button>
        </form>
        {!!issued.length && (
          <div className="line">
            <p>{tr("화면을 떠나면 코드를 다시 볼 수 없습니다. 각 장치 담당자에게 해당 코드만 전달하세요.")}</p>
            {issued.map((t) => (
              <details key={t.id}>
                <summary>
                  {t.name} · {fmt(t.expires)}{tr(" 만료")}</summary>
                <SetupKey ticket={t} now={now} hide={()=>show(items=>items.filter(item=>item.id!==t.id))}/>
              </details>
            ))}
            <button onClick={() => show([])}>{tr("모든 코드 숨기기")}</button>
          </div>
        )}
      </article>
      <article className="fleet-box">
        <h2>
          <Layers size={19} />{tr(" 그룹 복구 정책")}</h2>
        <form
          className="ops-form"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            send(
              "save",
              {
                name: f.get("name"),
                limit: +f.get("limit"),
                reserveMiB: +f.get("reserve"),
                watchdog: f.has("watch"),
                watchdog5xx: f.has("errors"),
              },
              (x) => setPolicy(x.id),
            );
          }}
        >
          <label>{tr("정책 이름")}<input name="name" maxLength={64} required />
          </label>
          <div className="fleet-pair">
            <label>{tr("자동 재시작 횟수")}<input
                type="number"
                name="limit"
                required
                min={0}
                max={8}
                defaultValue={3}
              />
            </label>
            <label>{tr("디스크 여유 MiB")}<input
                type="number"
                name="reserve"
                required
                min={0}
                max={1048576}
                defaultValue={512}
              />
            </label>
          </div>
          <div className="row">
            <label>
              <input name="watch" type="checkbox" />{tr(" 무응답 자동 복구")}</label>
            <label>
              <input name="errors" type="checkbox" />{tr(" HTTP 5xx 포함")}</label>
          </div>
          <button disabled={busy}>{tr("정책 저장")}</button>
        </form>
        {current && (
          <div className="line ops-form">
            <select
              aria-label={tr("저장한 정책")}
              value={current.id}
              onChange={(e) => setPolicy(e.target.value)}
            >
              {templates.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <small>{tr("재시작 ")}{current.limit}{tr("회 · ")}{current.reserveMiB}{tr(" MiB · 자동 복구")}{" "}
              {current.watchdog
                ? current.watchdog5xx
                  ? tr("5xx 포함")
                  : tr("켜짐")
                : tr("꺼짐")}
            </small>
            <select
              aria-label={tr("적용 그룹")}
              value={selected.length ? key(selected[0]) : ""}
              onChange={(e) => choose(e.target.value)}
            >
              {groups.map((g) => (
                <option key={g} value={g}>
                  {JSON.parse(g).join(" / ")}
                </option>
              ))}
            </select>
            <div className="row">
              <button
                disabled={busy || !selected.length || selected.length > 100}
                onClick={async () => {
                  const { app, group } = selected[0];
                  if (
                    await ask(
                      tr("복구 정책 적용"),
                      current.name +
                        tr(" 정책으로 ") +
                        app +
                        " / " +
                        group +
                        tr("의 설정을 변경합니다. 런타임이 재시작될 수 있습니다."),
                      tr("적용"),
                      true,
                      [["대상", selected.length + "대"]],
                      undefined,
                      <p>{selected.map((d) => d.name).join(", ")}</p>,
                    )
                  )
                    send("apply", {
                      id: current.id,
                      app,
                      group,
                      expected: Object.fromEntries(
                        selected.map((d) => [d.id, d.generation]),
                      ),
                    });
                }}
              >
                {selected.length}{tr("대에 적용")}</button>
              <button
                disabled={busy}
                onClick={async () => {
                  if (
                    await ask(
                      tr("정책 삭제"),
                      current.name +
                        tr(" 템플릿을 삭제합니다. 적용된 장치 설정은 유지됩니다."),
                      tr("삭제"),
                      true,
                    )
                  )
                    send("delete", { id: current.id });
                }}
              >{tr("삭제")}</button>
            </div>
          </div>
        )}
      </article>
      <article className="fleet-box fleet-certs">
        <div className="row">
          <h2>
            <ShieldCheck size={19} />{tr(" 장치 인증서")}</h2>
          <b>{tr("점검 필요 ")}{certs.filter(risk).length} / {certs.length}{tr("대")}</b>
          <input
            type="search"
            placeholder={tr("장치명 검색")}
            aria-label={tr("인증서 장치 검색")}
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <p>{tr("만료 14일 전부터 지원 Agent가 자동 갱신합니다. 조기 갱신은 같은 장치 키로 새 인증서를 발급합니다.")}</p>
        {certs
          .filter((d) =>
            d.name.toLowerCase().includes(filter.trim().toLowerCase()),
          )
          .map((d) => {
            const x = d.identity,
              pending = x?.pending || x?.requested;
            return (
              <div key={d.id} className="line fleet-cert">
                <div>
                  <b>{d.name}</b>
                  <br />
                  <small>
                    {d.app} / {d.group} · {d.online ? tr("온라인") : tr("오프라인")}
                  </small>
                </div>
                <span
                  className={
                    "outcome " +
                    (risk(d) ? "failed" : pending ? "pending" : "success")
                  }
                >
                  {!x
                    ? tr("인증서 없음")
                    : x.expires <= now
                      ? tr("만료")
                      : pending
                        ? tr("갱신 대기")
                        : risk(d)
                          ? tr("만료 임박")
                          : tr("유효")}
                </span>
                <small>
                  {x ? fmt(x.expires) + tr(" 만료") : tr("인증서 기반 등록 필요")}
                </small>
                <button
                  disabled={
                    busy ||
                    !d.online ||
                    !x ||
                    pending ||
                    x.expires <= now ||
                    !d.autoRenew ||
                    d.pendingApproval
                  }
                  onClick={async () => {
                    if (
                      await ask(
                        tr("인증서 조기 갱신"),
                        d.name + tr("의 다음 인증 연결에서 갱신을 시작합니다."),
                        tr("갱신 요청"),
                        true,
                        [["현재 만료일", fmt(x.expires)]],
                      )
                    )
                      send("renew", { id: d.id, fingerprint: x.fingerprint });
                  }}
                >{tr("조기 갱신")}</button>
              </div>
            );
          })}
      </article>
    </>
  );
}
