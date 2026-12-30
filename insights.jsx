import { tr, locale } from "./i18n.mjs";
import { eventNames } from "./incident-analysis.mjs";
import React, { useState, useId } from "react";
import { Activity, ArrowUpRight } from "lucide-react";
import { Empty } from "./console-ui";

const clock = (t) => new Date(t).toLocaleTimeString(locale(), { hour12: false });
const pct = (n) => (Number.isFinite(n) ? Number(n.toFixed(1)) + "%" : "—");
function Plot({ rows, metric, label, color, start, end, point }) {
  const uid = useId();
  const x = (t) => 8 + (384 * (t - start)) / (end - start),
    y = (n) => 105 - n;
  const groups = [];
  let prev;
  for (const p of rows) {
    if (!Number.isFinite(p[metric])) {
      prev = null;
      continue;
    }
    if (!prev || p.time - prev.time > 16000) groups.push([]);
    groups.at(-1).push(p);
    prev = p;
  }
  const values = groups.flat().map((p) => p[metric]);
  const last = point || rows.at(-1);
  return (
    <div className="chart">
      <div className="row">
        <b>
          <i style={{ background: color }} />
          {tr(label)}
        </b>
        <strong>{pct(last?.[metric])}</strong>
      </div>
      <svg
        viewBox="0 0 400 114"
        role="img"
        aria-label={tr(label) + tr(" 추이 ") + pct(last?.[metric])}
      >
        <defs>
          <linearGradient id={uid} x2="0" y2="1">
            <stop stopColor={color} stopOpacity=".24" />
            <stop offset="1" stopColor={color} stopOpacity=".02" />
          </linearGradient>
        </defs>
        {[5, 55, 105].map((h) => (
          <path
            key={h}
            d={"M8 " + h + " H392"}
            stroke="var(--ui-control-border, #cedce4)"
            strokeDasharray="4 4"
          />
        ))}
        {groups.map((group) => {
          const path = group
            .map((p, i) => (i ? "L" : "M") + x(p.time) + " " + y(p[metric]))
            .join(" ");
          return (
            <g key={group[0].time}>
              <path
                d={path + " V105 H" + x(group[0].time) + " Z"}
                fill={"url(#" + uid + ")"}
              />
              <path
                d={path}
                fill="none"
                strokeWidth="2.4"
                stroke={color}
                strokeLinejoin="round"
              />
              {group.length === 1 && (
                <circle
                  cx={x(group[0].time)}
                  cy={y(group[0][metric])}
                  r="3"
                  fill={color}
                />
              )}
            </g>
          );
        })}
        {point && (
          <path
            d={"M" + x(point.time) + " 0 V110"}
            stroke={color}
            strokeDasharray="3 3"
          />
        )}
        {Number.isFinite(last?.[metric]) && (
          <circle
            cx={x(last.time)}
            cy={y(last[metric])}
            r="5"
            stroke="var(--ui-inset, white)"
            strokeWidth="2"
            fill={color}
          />
        )}
      </svg>
      <div className="row">
        <small>{clock(start)}</small>
        <small>
          {values.length ? tr("최대 ") + pct(Math.max(...values)) : tr("측정값 없음")}
        </small>
        <small>{clock(end)}</small>
      </div>
    </div>
  );
}

export function Resources({ d, now, devices, choose, open }) {
  const [minutes, setMinutes] = useState(1),
    [cursor, setCursor] = useState(null);
  const end = now || Date.now(),
    start = end - minutes * 60000;
  const rows = (d.samples || []).filter(
    (p) => p.time >= start && p.time <= end,
  );
  const point = rows.find((p) => p.time === cursor);
  return (
    <article className="pane resource-view">
      <div className="row">
        <h2>
          <Activity size={19} />{tr(" 리소스 추이")}</h2>
        {devices && (
          <select
            aria-label={tr("리소스 장치")}
            value={d.id}
            onChange={(e) => {
              setCursor(null);
              choose(e.target.value);
            }}
          >
            {devices.map((x) => (
              <option key={x.id} value={x.id}>
                {x.app} / {x.name}
              </option>
            ))}
          </select>
        )}
        <div className="time-window" role="group" aria-label={tr("조회 기간")}>
          {[1, 5, 10].map((m) => (
            <button
              key={m}
              aria-pressed={minutes === m}
              onClick={() => {
                setMinutes(m);
                setCursor(null);
              }}
            >
              {m}{tr("분")}</button>
          ))}
        </div>
      </div>
      <RuntimeHealth d={d} />
      <div className="row agent-summary">
        <span
          className={
            "outcome " + (d.online ? "success" : d.seen ? "offline" : "pending")
          }
        >
          {d.online
            ? tr("Agent 연결됨")
            : d.seen
              ? tr("Agent 연결 끊김")
              : tr("Agent 연결 대기")}
        </span>
        <small>
          {[
            d.agent && "Agent " + d.agent,
            d.transport,
            d.seen ? "최근 보고 " + clock(d.seen) : "보고 대기",
          ]
            .filter(Boolean)
            .join(" · ")}
        </small>
        {open && (
          <button className="link" onClick={() => open(d.id)}>{tr("장치 상세 ")}<ArrowUpRight size={15} />
          </button>
        )}
      </div>
      {rows.length ? (
        <>
          <div className="two">
            {["cpu", "ram", "disk"].map((metric, i) => (
              <Plot
                key={metric}
                {...{ rows, metric, start, end, point }}
                label={tr(["CPU", "메모리", "디스크"][i])}
                color={
                  [
                    "var(--ui-accent, #007968)",
                    "var(--ui-info, #4568c9)",
                    "var(--ui-warning, #a8601c)",
                  ][i]
                }
              />
            ))}
          </div>
          <div className="sample-picker">
            <small>
              {point ? tr("선택 ") : tr("최근 ")}
              {clock((point || rows.at(-1)).time)}
            </small>
            <input
              aria-label={tr("측정 시점")}
              type="range"
              min="0"
              max={rows.length - 1}
              disabled={rows.length < 2}
              value={point ? rows.indexOf(point) : rows.length - 1}
              aria-valuetext={clock((point || rows.at(-1)).time)}
              onChange={(e) => setCursor(rows[e.target.value].time)}
            />
            <button
              className="link"
              disabled={!point}
              onClick={() => setCursor(null)}
            >{tr("최신값")}</button>
          </div>
        </>
      ) : (
        <Empty title={tr("이 구간에 측정값이 없습니다")}>
          {d.online
            ? tr("다음 보고를 기다리거나 조회 기간을 늘려 보세요.")
            : tr("Agent가 연결되면 장치 사용률이 표시됩니다.")}
        </Empty>
      )}
    </article>
  );
}
const outcomes = {
  success: "적용 성공",
  rollback: "자동 복원",
  failed: "적용 실패",
  pending: "응답 대기",
  superseded: "후속 명령으로 대체",
};
export function Timeline({ items, select }) {
  return (
    <ol className="deploy-track">
      {items.map(({ d, v, number }) => (
        <li key={d.id + "-" + number} className={v.outcome}>
          <div className="row">
            <div>
              {select && (
                <button className="link" onClick={() => select(d.id)}>
                  {d.name}
                </button>
              )}{" "}
              <b>v{number}</b>
              {!select && (
                <small>
                  {d.current === number ? tr(" · 최근 적용") : ""}
                  {number === d.versions.length ? tr(" · 목표 버전") : ""}
                </small>
              )}
            </div>
            <span className={"outcome " + v.outcome}>
              {outcomes[v.outcome] || tr("기록 없음")}
            </span>
          </div>
          <small>
            {new Date(v.time).toLocaleString(locale())} · {v.actor || "—"}
            {!select && " · " + v.flows.length + tr("개 노드")}
            {v.finished &&
              " · " +
                Math.max(0, Math.round((v.finished - v.time) / 1000)) +
                tr("초")}
          </small>
          {v.outcome === "rollback" && v.activeVersion != null && (
            <p>v{v.activeVersion}{tr(" 버전으로 복원")}</p>
          )}
          {!select && v.reason && <p>{tr(v.reason)}</p>}
        </li>
      ))}
    </ol>
  );
}
function RuntimeHealth({ d }) {
  const memory = (v) =>
    Number.isFinite(v) ? (v / 1048576).toFixed(1) + " MiB" : "—";
  const history = [
    ...(d.agentEvents || []).map((e) => ({
      time: e.time,
      text: eventNames[e.kind] || e.kind,
      version: e.version,
    })),
    ...(d.incidents || []).flatMap((e) => [
      { time: e.opened, text: "경보 · " + e.message },
      ...(e.resolved
        ? [{ time: e.resolved, text: "해제 · " + e.message }]
        : []),
    ]),
  ].sort((a, b) => b.time - a.time);
  const stats = d.runtimeStats;
  const help = d.failure?.includes("패키지")
    ? "장치의 승인 프로필, 디스크 여유 및 저장소 연결을 확인하세요."
    : d.failure?.includes("상태 확인")
      ? "상태 확인 경로와 HTTP 응답 코드를 확인하세요."
      : d.failure
        ? "런타임 로그와 이전 정상 배포를 확인하세요."
        : "";
  return (
    <div className="runtime-health">
      <div className="health-grid">
        {[
          ["런타임", d.online ? d.status || "확인 중" : "연결 대기"],
          [
            "적용 / 목표",
            "v" +
              (d.current || 0) +
              " / v" +
              d.versions.length +
              (d.deployLocked ? " · 잠김" : ""),
          ],
          ["런타임 CPU", pct(stats?.cpu ?? d.processCpu)],
          ["런타임 메모리", stats ? pct(stats.ram) : memory(d.processBytes)],
          ["저장소 여유", memory(d.availableBytes)],
        ].map(([title, value]) => (
          <div key={title}>
            <small>{tr(title)}</small>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      {help && (
        <p className="form-error">
          {tr(d.failure)} · {tr(help)}
        </p>
      )}
      {history.length > 0 && (
        <details>
          <summary>{tr("장애 및 복구 이력 · ")}{history.length}{tr("건")}</summary>
          <ol>
            {history.map((e, i) => (
              <li key={i}>
                <time>{new Date(e.time).toLocaleString(locale())}</time> {e.text}{" "}
                {e.version ? "· v" + e.version : ""}
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}
