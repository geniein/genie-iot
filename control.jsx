import { tr } from "./i18n.mjs";
import React, { useState } from "react";
const keys = ["factory", "line", "equipment"];
export const labels = ["공장", "라인", "설비"];
export const matches = (d, filter) =>
  filter.every((value, i) => !value || d.monitor[keys[i]] === value);
const severity = (kind) =>
  ["offline", "runtime", "storage", "http"].includes(kind) ? "긴급" : "경고";
export function Level({ kind }) {
  const name = severity(kind);
  return (
    <span className={"outcome " + (name === "긴급" ? "failed" : "pending")}>
      {tr(name)}
    </span>
  );
}
function download(result, names) {
  const rows = [
    [
      "장치",
      "장치 ID",
      "등급",
      "장애 유형",
      "발생 건수",
      "확인 건수",
      "해제 건수",
      "평균 복구 시간(분)",
      "발송 실패 장애 수",
    ],
    ...result.data.map((x) => [
      x.device,
      x.instance,
      severity(x.kind),
      names[x.kind],
      x.total,
      x.acknowledged,
      x.closed,
      x.closed ? (x.duration / x.closed / 60000).toFixed(2) : "",
      x.failed,
    ]),
    [],
    ["장치", "장치 ID", "버전", "배포 시각(UTC)", "결과", "작업자"],
    ...result.deployments.map((x) => [
      x.device,
      x.instance,
      x.version,
      new Date(x.time).toISOString(),
      x.outcome,
      x.actor,
    ]),
  ];
  const escape = (x) => {
    let s = String(x ?? "");
    if (/^\s*[=+@-]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob(
      ["\ufeff" + rows.map((row) => row.map(escape).join(",")).join("\r\n")],
      { type: "text/csv;charset=utf-8" },
    ),
  );
  link.download =
    "operations-" +
    result.days +
    "d-" +
    new Date().toISOString().slice(0, 10) +
    ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
function Summary({ team, devices, api, names }) {
  const [days, setDays] = useState(7),
    [result, setResult] = useState(),
    [error, fail] = useState(""),
    [busy, setBusy] = useState(false);
  const sum = (k) => result.data.reduce((n, x) => n + (x[k] || 0), 0);
  return (
    <div className="report-box">
      <div className="row">
        <select
          aria-label={tr("보고서 기간")}
          value={days}
          disabled={busy}
          onChange={(e) => {
            setDays(+e.target.value);
            setResult(null);
          }}
        >
          {[1, 7, 30].map((n) => (
            <option key={n} value={n}>{tr("최근 ")}{n}{tr("일")}</option>
          ))}
        </select>
        <button
          disabled={busy || !devices.length}
          onClick={async () => {
            setBusy(true);
            fail("");
            setResult(null);
            try {
              setResult(
                await api("report", {
                  team,
                  days,
                  ids: devices.map((d) => d.id),
                }),
              );
            } catch (e) {
              fail(e.message);
            } finally {
              setBusy(false);
            }
          }}
        >{tr("운영 보고서 조회")}</button>
        {result && (
          <button onClick={() => download(result, names)}>{tr("CSV 다운로드")}</button>
        )}
      </div>
      {error && <p role="alert">{tr(error)}</p>}
      {result && (
        <p role="status">{tr("배포 ")}{result.deployments.length}{tr("건 · 장애 ")}{sum("total")}{tr("건 · 해제")}{" "}
          {sum("closed")}{tr("건 · 평균 복구")}{" "}
          {sum("closed")
            ? (sum("duration") / sum("closed") / 60000).toFixed(1) + tr("분")
            : "—"}{" "}{tr("· 외부 알림 발송 실패 ")}{sum("failed")}{tr("건")}</p>
      )}
    </div>
  );
}
export function Control({
  all,
  devices,
  filter,
  set,
  api,
  team,
  names,
  channels,
}) {
  const online = devices.filter((d) => d.online);
  const active = devices.flatMap((d) => d.incidents.filter((i) => !i.resolved));
  const mqtt = devices.filter(
    (d) => (d.transport || d.monitor.transport) === "MQTT",
  );
  return (
    <article className="control">
      <div className="row">
        <h2>{tr("설비 관제")}</h2>
        {keys.map((k, i) => (
          <select
            aria-label={tr(labels[i]) + tr(" 필터")}
            key={k}
            value={filter[i] || ""}
            disabled={i > 0 && !filter[i - 1]}
            onChange={(e) => set([...filter.slice(0, i), e.target.value])}
          >
            <option value="">{tr("전체 ")}{tr(labels[i])}</option>
            {[
              ...new Set(
                all
                  .filter((d) => matches(d, filter.slice(0, i)))
                  .map((d) => d.monitor[k])
                  .filter(Boolean),
              ),
            ]
              .sort()
              .map((s) => (
                <option key={s}>{s}</option>
              ))}
          </select>
        ))}
        {filter.some(Boolean) && (
          <button onClick={() => set([])}>{tr("초기화")}</button>
        )}
      </div>
      <div className="control-count">
        {[
          ["Agent 연결", online.length + " / " + devices.length],
          [
            "MQTT 응답",
            mqtt.filter((d) => d.online).length + " / " + mqtt.length,
          ],
          [
            "긴급 장애",
            active.filter((i) => severity(i.kind) === "긴급").length,
          ],
          ["미확인 장애", active.filter((i) => !i.acknowledged).length],
        ].map(([title, n]) => (
          <div key={title}>
            <small>{tr(title)}</small>
            <strong>{n}</strong>
          </div>
        ))}
      </div>
      <Summary
        key={JSON.stringify(devices.map((x) => x.id))}
        {...{ devices, team, api, names }}
      />
      {channels && (
        <small>{tr("외부 알림 ·")}{" "}
          {channels
            .filter((c) => c.team === team)
            .map(
              (c) =>
                c.id +
                " (" +
                c.type +
                ") · " +
                (c.minimum === "critical" ? "긴급" : "경고 이상") +
                " · " +
                (c.delayMinutes ? c.delayMinutes + "분 미확인" : "즉시"),
            )
            .join(" / ") || tr("설정된 채널 없음")}
        </small>
      )}
    </article>
  );
}
