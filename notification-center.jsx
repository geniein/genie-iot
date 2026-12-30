import { tr } from "./i18n.mjs";
import React, { useState, useEffect } from "react";
import { useAsk } from "./dialogs";
export function NotificationCenter({ api, run, team, all, busy, fmt, names }) {
  const [open, toggle] = useState(false),
    [state, update] = useState({ channels: [], rows: [] }),
    [error, fail] = useState(""),
    [tick, reload] = useState(0),
    [filter, show] = useState("");
  const ask = useAsk();
  useEffect(() => {
    if (!open) return;
    let active = true,
      timer;
    async function load() {
      try {
        const v = await api("notifications", { team, action: "list" });
        if (active) {
          update(v);
          fail("");
        }
      } catch (e) {
        if (active) fail(e.message);
      }
      if (active) timer = setTimeout(load, 10000);
    }
    load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, team, tick, api]);
  const send = (body) =>
    run("notifications", { team, ...body }, () => reload((x) => x + 1));
  const rows = state.rows.filter((r) => !filter || r.status === filter);
  const types = {
    pending: "대기",
    sent: "발송 완료",
    failed: "실패",
    closed: "종료",
  };
  return (
    <article className="ops-form notify-center">
      <div className="row">
        <h2>{tr("외부 알림 관리")}</h2>
        <button aria-expanded={open} onClick={() => toggle(!open)}>
          {open ? tr("접기") : tr("채널 정책 및 이력")}
        </button>
      </div>
      {open && (
        <>
          {error && <p role="alert">{tr(error)}</p>}
          {!state.channels.length && (
            <p>{tr("서버의 FLOW_ALERT_FILE에서 이메일, Slack 또는 Webhook 채널을 등록하세요.")}</p>
          )}
          {state.channels.map((c) => (
            <form
              key={c.id + "-" + c.revision}
              className="ops-form"
              onSubmit={async (e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                const m = data.get("minutes");
                const body = {
                  action: "policy",
                  channel: c.id,
                  revision: c.revision,
                  project: data.get("project"),
                  kinds: data.getAll("kind"),
                  minutes: m === "" ? null : Number(m),
                };
                if (
                  await ask(
                    tr("알림 정책 저장"),
                    c.id +
                      tr(" 채널의 발송 정책을 변경합니다. 이미 발송 중인 알림에는 적용되지 않습니다."),
                    tr("저장"),
                  )
                )
                  send(body);
              }}
            >
              <div className="row">
                <b>
                  {c.id} · {c.type}
                </b>
                <span>
                  {c.until > Date.now()
                    ? fmt(c.until) + tr("까지 일시정지")
                    : tr("활성")}{" "}
                  · {c.minimum === "critical" ? tr("긴급") : tr("경고 이상")} ·{" "}
                  {c.delayMinutes ? c.delayMinutes + tr("분 미확인") : tr("즉시")}
                </span>
              </div>
              <div className="row">
                <label>{tr("수신 대상 앱")}<select name="project" defaultValue={c.project}>
                    <option value="">{tr("전체 앱")}</option>
                    {[
                      ...new Set(
                        [...all.map((d) => d.app), c.project].filter(Boolean),
                      ),
                    ].map((app) => (
                      <option key={app}>{app}</option>
                    ))}
                  </select>
                </label>
                <label>{tr("발송 제어")}<select name="minutes" defaultValue="">
                    <option value="">{tr("현재 상태 유지")}</option>
                    <option value="0">{tr("즉시 재개")}</option>
                    {[15, 60, 240].map((m) => (
                      <option key={m} value={m}>
                        {m}{tr("분 일시정지")}</option>
                    ))}
                  </select>
                </label>
              </div>
              <small>{tr("발송할 장애 유형을 선택하세요. 선택하지 않으면 채널 등급에 맞는 모든 유형을 보냅니다.")}</small>
              <div className="row">
                {Object.entries(names)
                  .filter(
                    ([k]) =>
                      c.minimum !== "critical" ||
                      ["offline", "runtime", "storage", "http"].includes(k),
                  )
                  .map(([k, v]) => (
                    <label className="approval-choice" key={k}>
                      <input
                        type="checkbox"
                        name="kind"
                        value={k}
                        defaultChecked={c.kinds.includes(k)}
                      />
                      {tr(v)}
                    </label>
                  ))}
              </div>
              <button disabled={busy}>{tr("알림 정책 저장")}</button>
            </form>
          ))}
          <div className="row">
            <h3>{tr("최근 발송 이력 · 최대 100건")}</h3>
            <select
              aria-label={tr("발송 상태")}
              value={filter}
              onChange={(e) => show(e.target.value)}
            >
              <option value="">{tr("전체 상태")}</option>
              {Object.entries(types).map(([k, v]) => (
                <option key={k} value={k}>
                  {tr(v)}
                </option>
              ))}
            </select>
          </div>
          <div className="center-list">
            {!rows.length && <small>{tr("해당 발송 이력이 없습니다.")}</small>}
            {rows.map((r) => (
              <div
                className="line"
                key={JSON.stringify([r.channel, r.incident, r.phase])}
              >
                <b>
                  {r.channel} · {r.name} · {tr(names[r.kind]) || r.kind}
                </b>
                <p>
                  {
                    tr({
                      open: "발생",
                      resolved: "해제",
                      escalate: "미확인 재알림",
                    }[r.phase])
                  }{" "}
                  · {tr(types[r.status])}{tr(" · 시도 ")}{r.attempts}{tr("회 ·")}{" "}
                  {r.sent ? tr("발송 ") : tr("발생 ")}
                  {fmt(r.sent || r.opened)}
                </p>
                {r.status === "failed" && (
                  <button
                    disabled={
                      busy ||
                      !state.channels.some(
                        (c) => c.id === r.channel && c.until <= Date.now(),
                      )
                    }
                    onClick={async () => {
                      if (
                        await ask(
                          tr("실패 알림 재시도"),
                          r.channel + tr(" 외부 채널로 이 알림을 다시 발송합니다."),
                          tr("재시도"),
                        )
                      )
                        send({
                          action: "retry",
                          incident: r.incident,
                          phase: r.phase,
                          channel: r.channel,
                        });
                    }}
                  >{tr("실패 알림 재시도")}</button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </article>
  );
}
