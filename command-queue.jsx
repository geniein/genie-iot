import { tr } from "./i18n.mjs";
import React, { useState, useEffect } from "react";
import { useAsk } from "./dialogs";
const labels = {
  start: "시작",
  stop: "중지",
  restart: "재시작",
  deploy: "배포",
  waiting: "순서 대기",
  issued: "적용 확인 중",
  delayed: "응답 지연",
  failed: "실패",
  success: "적용 완료",
  backoff: "재시도 대기",
  cancelled: "취소됨",
  rollback: "자동 복원",
  superseded: "후속 명령으로 대체",
  blocked: "실패 후 차단",
  expired: "기한 만료",
};
export function CommandQueue({ data, devices, scope, api, run, busy, fmt }) {
  const [id, choose] = useState(""),
    [rows, load] = useState([]),
    [error, fail] = useState(""),
    [query, search] = useState("");
  const ask = useAsk();
  const list = devices.filter(
    (d) =>
      !d.disabled &&
      !d.pendingApproval &&
      (d.name + " " + d.app + " " + d.group)
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const d = list.find((d) => d.id === id) || list[0];
  useEffect(() => {
    let live = true;
    if (d)
      api("queue", { action: "list", id: d.id, team: scope })
        .then((r) => {
          if (live) {
            load(r.entries);
            fail("");
          }
        })
        .catch((e) => {
          if (live) fail(e.message);
        });
    return () => {
      live = false;
    };
  }, [d?.id, data.revision, scope, query]);
  const snaps = data.library.filter((x) => x.team === scope);
  const send = (action, extra) =>
    run("queue", {
      team: scope,
      id: d.id,
      expected: d.generation,
      action,
      ...extra,
    });
  const pending = rows
    .filter((x) =>
      ["issued", "waiting", "delayed", "backoff"].includes(x.status),
    )
    .reverse();
  const history = rows.filter((x) => !pending.includes(x));
  return (
    <>
      <article className="ops-form">
        <h2>{tr("순차 명령 등록")}</h2>
        <input
          placeholder={tr("장치명, 앱, 그룹 검색")}
          value={query}
          onChange={(e) => {
            search(e.target.value);
            load([]);
            choose("");
          }}
        />
        {!d ? (
          <p>{tr("해당 장치가 없습니다.")}</p>
        ) : (
          <>
            <select
              aria-label={tr("명령 대상")}
              value={d.id}
              onChange={(e) => {
                choose(e.target.value);
                load([]);
              }}
            >
              {list.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}{tr(" · 대기 ")}{x.commandSummary?.depth || 0}{tr("건")}</option>
              ))}
            </select>
            <small>
              {d.app} / {d.group} · {d.online ? tr(d.status) : tr("오프라인")}{tr(" · 세대")}{" "}
              {d.generation}
            </small>
            <form
              key={d.id}
              className="ops-form"
              onSubmit={async (e) => {
                e.preventDefault();
                const f = Object.fromEntries(new FormData(e.currentTarget));
                const steps =
                  f.sequence === "cycle"
                    ? [{ action: "stop" }, { action: "start" }]
                    : [
                        {
                          action: f.sequence,
                          snapshot:
                            f.sequence === "deploy" ? f.snapshot : undefined,
                        },
                      ];
                if (
                  await ask(
                    tr("순차 명령 등록"),
                    d.name +
                      " · " +
                      steps.map((x) => labels[x.action]).join(" → ") +
                      tr(". 앞 명령이 성공하면 다음 명령을 실행합니다."),
                    tr("큐에 등록"),
                  )
                )
                  send("enqueue", {
                    steps,
                    ttl: +f.ttl * 60,
                    retries: +f.retries,
                  });
              }}
            >
              <label>{tr("실행 순서")}<select name="sequence" defaultValue="restart">
                  <option value="restart">{tr("재시작")}</option>
                  <option value="cycle">{tr("중지 → 시작")}</option>
                  <option value="stop">{tr("중지")}</option>
                  <option value="start">{tr("시작")}</option>
                  <option disabled={!snaps.length} value="deploy">{tr("스냅샷 배포")}</option>
                </select>
              </label>
              {!!snaps.length && (
                <label>{tr("배포할 때 사용할 스냅샷")}<select name="snapshot">
                    {snaps.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} · {s.source}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="two">
                <label>{tr("대기 기한 (분)")}<input
                    type="number"
                    required
                    min="1"
                    max="1440"
                    name="ttl"
                    defaultValue="60"
                  />
                </label>
                <label>{tr("실패 시 재시도")}<input
                    type="number"
                    required
                    name="retries"
                    min="0"
                    max="3"
                    defaultValue="0"
                  />
                </label>
              </div>
              <small>{tr("장치당 최대 20건입니다. 즉시 명령을 내리면 대기 중인 순차 작업은 대체됩니다. 발행된 명령은 취소할 수 없습니다.")}</small>
              <button className="ts-button" disabled={busy}>{tr("큐에 등록")}</button>
            </form>
          </>
        )}
      </article>
      <article className="command-history">
        <h2>{tr("처리 현황 · ")}{pending.length}{tr("건 대기")}</h2>
        {error && <p role="alert">{tr(error)}</p>}
        {!rows.length && <p>{tr("최근 명령이 없습니다.")}</p>}
        {[...pending, ...history].map((x) => (
          <div key={x.id} className="line">
            <div className="row">
              <strong>
                {tr(labels[x.action])} {x.name || ""}
              </strong>
              <span
                className={
                  "outcome " +
                  (x.status === "success"
                    ? "success"
                    : pending.includes(x)
                      ? "pending"
                      : "failed")
                }
              >
                {tr(labels[x.status])}
              </span>
            </div>
            <small>
              {x.ordered ? tr("순차") : tr("즉시")} · {x.actor} · {fmt(x.created)} ·{" "}
              {x.attempts}{tr("회 발행")}</small>
            {x.issued && (
              <small>{tr("세대 ")}{x.generation} · v{x.version} ·{" "}
                {x.finished
                  ? tr("처리 ") + fmt(x.finished)
                  : tr("발행 ") + fmt(x.issued)}
              </small>
            )}
            {["waiting", "backoff"].includes(x.status) && (
              <div className="row">
                <small>{fmt(x.expires)}{tr(" 만료")}</small>
                <button
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await ask(
                        tr("대기 취소"),
                        tr("선택한 명령과 뒤에 대기하는 명령의 실행을 중단합니다."),
                        tr("대기 취소"),
                        true,
                      )
                    )
                      send("cancel", { commandId: x.id });
                  }}
                >{tr("대기 취소")}</button>
              </div>
            )}
            {!pending.length &&
              x.ordered &&
              ["failed", "rollback", "blocked", "expired"].includes(x.status) &&
              (x.generation ?? x.base) === d?.generation && (
                <button
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await ask(
                        tr("명령 다시 등록"),
                        tr(labels[x.action]) + tr(" 명령을 다시 요청합니다."),
                        tr("다시 등록"),
                      )
                    )
                      send("retry", { commandId: x.id });
                  }}
                >{tr("다시 등록")}</button>
              )}
          </div>
        ))}
      </article>
    </>
  );
}
