import { tr, locale } from "./i18n.mjs";
import React, { useEffect, useState } from "react";
const colors = ["#12a38f", "#6588ef", "#d98a22"];
const keys = { cpu: "CPU", ram: "메모리", disk: "디스크" };
const pct = (n) => (Number.isFinite(n) ? n.toFixed(1) + "%" : "—");
const time = (t) =>
  new Date(t).toLocaleTimeString(locale(), { hourCycle: "h23" });
function download(series) {
  const lines = ["instance,time_utc,cpu,ram,disk,cpu_peak,ram_peak,disk_peak"];
  for (const s of series)
    for (const p of s.points)
      lines.push(
        [
          /^[a-zA-Z0-9_-]+$/.test(s.id) && !s.id.startsWith("-")
            ? s.id
            : `"'${String(s.id).replaceAll('"', '""')}"`,
          new Date(p.time).toISOString(),
          ...Object.keys(keys).map((k) => p[k]),
          ...Object.keys(keys).map((k) => p[k + "_peak"] ?? p[k]),
        ].join(","),
      );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([lines.join("\r\n")], { type: "text/csv" }),
  );
  a.download = "resources.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
export function History({ devices, team, initialId, api, select }) {
  const [chosen, pick] = useState([initialId]),
    [minutes, range] = useState(60),
    [metric, setMetric] = useState("cpu"),
    [data, set] = useState(),
    [error, fail] = useState(""),
    [cursor, seek] = useState(1000);
  const visible = new Map(devices.map((x) => [x.id, x]));
  const ids = chosen.filter((id) => visible.has(id));
  if (!ids.length && devices.length) ids.push(devices[0].id);
  const key = JSON.stringify({ team, minutes, ids });
  useEffect(() => {
    let active = true,
      timer;
    fail("");
    set(null);
    seek(1000);
    async function poll() {
      try {
        const next = await api("resource-history", JSON.parse(key));
        if (active) {
          set({ ...next, key });
          fail("");
        }
      } catch (e) {
        if (active) fail(e.message);
      }
      if (active) timer = setTimeout(poll, minutes === 10 ? 5000 : 15000);
    }
    if (ids.length) poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key, api]);
  if (!ids.length) return null;
  const result = data?.key === key ? data : null,
    series = result?.series || [];
  const end = result?.now || Date.now(),
    span = minutes * 60000,
    start = end - span;
  const x = (t) => (1000 * (t - start)) / span,
    point = start + (span * cursor) / 1000;
  const gap = minutes === 10 ? 16000 : 90000;
  const events = ids
    .flatMap((id) => {
      const d = visible.get(id);
      return [
        ...d.versions.map((v, i) => ({
          time: v.time,
          desc: "배포 v" + (i + 1),
          id,
        })),
        ...(d.incidents || []).map((i) => ({
          id,
          time: i.opened,
          desc: i.message,
          alarm: true,
        })),
      ];
    })
    .filter((e) => e.time >= start && e.time <= end)
    .sort((a, b) => b.time - a.time);
  const rows = series.map(({ id, points }, i) => {
    let prev,
      path = "",
      last,
      peak = null,
      count = 0,
      sum = 0,
      nearest;
    for (const p of points) {
      if (!Number.isFinite(p[metric])) {
        prev = null;
        continue;
      }
      const n = p[metric];
      if (!nearest || Math.abs(p.time - point) < Math.abs(nearest.time - point))
        nearest = p;
      const px = x(p.time).toFixed(2),
        py = 200 - 2 * n;
      path +=
        (prev && p.time - prev.time < gap ? "L" : "M") + px + " " + py + "h0.4";
      count++;
      sum += n;
      peak = Math.max(peak ?? 0, p[metric + "_peak"] ?? n);
      prev = last = p;
    }
    return {
      id,
      color: colors[i],
      path,
      peak,
      avg: count ? sum / count : null,
      last,
      nearest:
        nearest && Math.abs(nearest.time - point) <= gap ? nearest : null,
    };
  });
  return (
    <article className="compare-history">
      <div className="row">
        <h2>{tr("장치 자원 비교")}</h2>
        <button
          disabled={!rows.some((r) => r.last)}
          onClick={() => download(series)}
        >{tr("표본 내보내기")}</button>
      </div>
      <div className="row trend-devices">
        {[0, 1, 2]
          .slice(0, Math.min(devices.length, ids.length + 1))
          .map((i) => (
            <select
              key={i}
              aria-label={tr("비교 장치 ") + (i + 1)}
              value={ids[i] || ""}
              onChange={(e) => {
                const next = [...ids];
                next[i] = e.target.value;
                pick(next.filter(Boolean));
              }}
            >
              {i > 0 && (
                <option value="">{ids[i] ? tr("비교 해제") : tr("+ 장치 추가")}</option>
              )}
              {devices
                .filter((d) => !ids.includes(d.id) || ids[i] === d.id)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} · {d.group}
                  </option>
                ))}
            </select>
          ))}
      </div>
      <div className="row trend-options">
        <select
          aria-label={tr("비교 지표")}
          value={metric}
          onChange={(e) => setMetric(e.target.value)}
        >
          {Object.entries(keys).map(([k, name]) => (
            <option key={k} value={k}>
              {tr(name)}
            </option>
          ))}
        </select>
        {[10, 60, 360, 1440].map((n) => (
          <button key={n} aria-pressed={minutes === n} onClick={() => range(n)}>
            {n === 10 ? tr("10분") : n / 60 + tr("시간")}
          </button>
        ))}
      </div>
      {error && <p role="alert">{tr(error)}</p>}
      <small>
        {minutes === 10 ? tr("약 5초 간격") : tr("1분별 평균")}{tr(" · 장애 발생은 빨간 선, 배포는 파란 선으로 표시합니다.")}</small>
      <div className="trend-frame">
        <div className="trend-axis" aria-hidden="true">
          {[100, 75, 50, 25, 0].map((n) => (
            <small key={n}>{n}%</small>
          ))}
        </div>
        <svg
          viewBox="0 0 1000 200"
          preserveAspectRatio="none"
          aria-label={keys[metric] + tr(" 사용률 비교")}
          role="img"
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            seek(
              Math.max(
                0,
                Math.min(
                  1000,
                  Math.round(((e.clientX - r.left) * 1000) / r.width),
                ),
              ),
            );
          }}
        >
          {[0, 50, 100, 150, 200].map((y) => (
            <path
              key={y}
              d={"M0 " + y + "H1000"}
              stroke="currentColor"
              opacity=".15"
            />
          ))}
          {events.slice(0, 100).map((e, i) => (
            <path
              key={i}
              d={"M" + x(e.time) + " 0v200"}
              stroke={e.alarm ? "#df5858" : "#548cfc"}
              strokeDasharray="4 4"
            />
          ))}
          {rows.map((r) => (
            <path
              key={r.id}
              d={r.path}
              stroke={r.color}
              strokeWidth="2.5"
              strokeLinecap="round"
              fill="none"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <path
            d={"M" + cursor + " 0v200"}
            stroke="currentColor"
            opacity=".7"
          />
        </svg>
        {!rows.some((r) => r.last) && (
          <span>
            {result ? tr("선택한 기간에 표본이 없습니다.") : tr("표본 조회 중")}
          </span>
        )}
      </div>
      <input
        type="range"
        min="0"
        max="1000"
        aria-label={tr("표본 시점")}
        value={cursor}
        onChange={(e) => seek(Number(e.target.value))}
      />
      <div className="row trend-scale">
        <small>{time(start)}</small>
        <b>{time(point)}</b>
        <small>{time(end)}</small>
      </div>
      {rows.map((r) => (
        <div key={r.id} className="row">
          <button className="link" onClick={() => select(r.id)}>
            <span style={{ color: r.color }}>● </span>
            {visible.get(r.id)?.name}
          </button>
          <b>{pct(r.nearest?.[metric])}</b>
          <small>{tr("평균 ")}{pct(r.avg)}{tr(" · 최대 ")}{pct(r.peak)}{tr(" · 마지막")}{" "}
            {r.last ? time(r.last.time) : tr("표본 없음")}
          </small>
        </div>
      ))}
      {events.slice(0, 5).map((e, i) => (
        <button
          className="link"
          key={i}
          onClick={() => seek(Math.round(x(e.time)))}
        >
          {time(e.time)} · {visible.get(e.id)?.name} · {tr(e.desc)}
        </button>
      ))}
    </article>
  );
}
