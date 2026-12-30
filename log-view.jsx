import { tr } from "./i18n.mjs";
import React, { useState, useRef, useEffect } from "react";
import { useAsk } from "./dialogs";
import { Radio, Pause, Play, Download, History } from "lucide-react";
const stamp = (t) => new Date(t).toLocaleString("sv-SE", { hour12: false });
const csv = (v) =>
  '"' +
  String(v)
    .replace(/^(?=\s*[=+@-])/, "'")
    .replaceAll('"', '""') +
  '"';
function download(rows, format, id) {
  const content = rows.map((x) => [
    new Date(x.time).toISOString(),
    x.source,
    x.level,
    x.message,
  ]);
  const text =
    format === "csv"
      ? "\uFEFFtime,source,level,message\r\n" +
        content.map((r) => r.map(csv).join(",")).join("\r\n")
      : content.map((r) => r.join("  ")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([text], {
      type:
        format === "csv"
          ? "text/csv;charset=utf-8"
          : "text/plain;charset=utf-8",
    }),
  );
  a.download = "logs-" + id.slice(0, 10) + "-" + Date.now() + "." + format;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
export function LogView({ api, d, admin, compact = false, open }) {
  const ask = useAsk();
  const [result, set] = useState({ rows: [], days: 30 }),
    [mode, connect] = useState("연결 중"),
    [paused, pause] = useState(false),
    [query, filter] = useState({}),
    [error, fail] = useState(""),
    [days, change] = useState(null),
    [follow, auto] = useState(true),
    [generation, reload] = useState(0),
    [page, browse] = useState(0);
  const list = useRef();
  const params = { id: d.id, compact, ...query };
  const rows = result.rows;
  function field(name) {
    return {
      value: query[name] || "",
      onChange: (e) => {
        const v = e.target.value;
        filter((old) => ({ ...old, [name]: v }));
        pause(false);
        browse(0);
        auto(true);
      },
    };
  }
  function request() {
    const { from, to, ...rest } = params;
    return {
      ...rest,
      from: from ? Date.parse(from) : undefined,
      to: to ? Date.parse(to) + 59999 : undefined,
    };
  }
  useEffect(() => {
    if (paused) return;
    let active = true,
      ws,
      timer,
      backup;
    const load = () => {
      if (query.from && query.to && query.from > query.to) {
        fail(tr("시작 일시와 종료 일시를 확인하세요."));
        return;
      }
      const listen = () => {
        if (!active) return;
        ws = new WebSocket(
          (location.protocol === "https:" ? "wss://" : "ws://") +
            location.host +
            "/logs/live",
        );
        ws.onopen = () =>
          ws.send(
            JSON.stringify({
              id: d.id,
              key: sessionStorage.getItem("key"),
              query: request(),
            }),
          );
        ws.onmessage = (e) => {
          if (!active) return;
          clearTimeout(backup);
          const update = JSON.parse(e.data);
          set((old) => {
            if (!update.delta) return update;
            const limit = compact ? 12 : 250,
              items = old.rows.concat(update.rows);
            return {
              ...update,
              rows: items.slice(-limit),
              more: old.more || items.length > limit,
            };
          });
          connect("실시간");
          fail("");
        };
        ws.onclose = async (event) => {
          if (!active) return;
          if (event.code === 1008) {
            set({ rows: [], days: 30 });
            fail(tr("로그 조회 권한 또는 세션을 확인하세요."));
            connect("연결 종료");
            return;
          }
          connect("재연결 중");
          try {
            const r = await api("logs", request());
            if (active) set(r);
          } catch (e) {
            if (active) fail(e.message);
          }
          if (active) backup = setTimeout(listen, 3000);
        };
      };
      listen();
    };
    connect("연결 중");
    fail("");
    timer = setTimeout(load, 220);
    return () => {
      active = false;
      clearTimeout(timer);
      clearTimeout(backup);
      ws?.close();
    };
  }, [d.id, query, paused, generation]);
  useEffect(() => {
    if (follow && list.current)
      list.current.scrollTop = list.current.scrollHeight;
  }, [rows, follow]);
  async function history() {
    const before = rows[0]?.id;
    pause(true);
    auto(false);
    try {
      const data = await api("logs", { ...request(), before });
      if (data.rows.length) {
        set(data);
        browse(page + 1);
        list.current.scrollTop = 0;
      }
    } catch (e) {
      fail(e.message);
    }
  }
  async function save(format) {
    try {
      const r = await api("logs", { ...request(), action: "export" });
      if (!r.rows.length) return fail(tr("내보낼 로그가 없습니다."));
      if (
        r.more &&
        !(await ask(
          tr("내보내기 범위"),
          tr("최근 10,000건을 내려받습니다. 더 오래된 기록은 기간을 좁혀 조회하세요."),
          tr("다운로드"),
        ))
      )
        return;
      download(r.rows, format, d.id);
    } catch (e) {
      fail(e.message);
    }
  }
  async function retain() {
    if (
      !(await ask(
        tr("로그 보관 기간 변경"),
        d.name +
          tr("에서 ") +
          days +
          tr("일이 지난 기록은 삭제되며 복구할 수 없습니다."),
        tr("적용"),
        true,
      ))
    )
      return;
    try {
      await api("logs", { id: d.id, action: "retain", days: Number(days) });
      change(null);
      pause(false);
      browse(0);
      reload((n) => n + 1);
    } catch (e) {
      fail(e.message);
    }
  }
  return (
    <article className={"logbook pane" + (compact ? " compact" : "")}>
      <div className="row">
        <h2>
          <Radio size={17} /> {compact ? tr("최근 로그") : tr("런타임 로그")}{" "}
          <small>{rows.length}{tr("건")}</small>
        </h2>
        <span
          className={
            "stream-state " +
            (!paused && mode === "실시간" ? "stream-live" : "")
          }
        >
          {paused ? (page ? tr("이전 기록") : tr("일시정지")) : mode}
        </span>
        {compact ? (
          <button className="link" onClick={open}>{tr("전체 로그 →")}</button>
        ) : (
          <button
            onClick={() => {
              pause(!paused);
              browse(0);
              auto(true);
            }}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
            {paused ? tr("다시 수신") : tr("화면 고정")}
          </button>
        )}
      </div>
      {!compact && (
        <>
          <div className="log-controls">
            <input
              type="search"
              aria-label={tr("로그 검색")}
              placeholder={tr("로그 검색")}
              maxLength={160}
              {...field("q")}
            />
            {admin && (
              <select aria-label={tr("로그 출처")} {...field("source")}>
                <option value="">{tr("전체 출처")}</option>
                <option value="node-red">Node-RED</option>
                <option value="software">{tr("소프트웨어")}</option>
              </select>
            )}
            <select aria-label={tr("로그 수준")} {...field("level")}>
              <option value="">{tr("전체 수준")}</option>
              {["fatal", "error", "warn", "info", "debug", "trace"].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
            <label>{tr("시작")}<input type="datetime-local" {...field("from")} />
            </label>
            <label>{tr("종료")}<input type="datetime-local" {...field("to")} />
            </label>
            <button
              onClick={() => {
                filter({});
                pause(false);
                browse(0);
                auto(true);
              }}
            >{tr("초기화")}</button>
          </div>
        </>
      )}
      {error && <p role="alert">{tr(error)}</p>}
      <div
        className="log-lines"
        ref={list}
        tabIndex={0}
        aria-label={tr("수집된 로그")}
      >
        {!rows.length ? (
          <p>
            {mode === "연결 중"
              ? tr("로그를 불러오는 중입니다.")
              : tr("조회된 로그가 없습니다.")}
          </p>
        ) : (
          rows.map((r) => (
            <div key={r.id}>
              <time>{stamp(r.time)}</time>
              <b data-level={r.level}>{r.level.toUpperCase()}</b>
              <span>{r.source}</span>
              <code>{r.message}</code>
            </div>
          ))
        )}
      </div>
      {!compact && (
        <>
          <div className="row log-foot">
            <button disabled={!result.more} onClick={history}>
              <History size={14} />{tr(" 이전 기록")}</button>
            <label>
              <input
                type="checkbox"
                checked={follow}
                onChange={(e) => auto(e.target.checked)}
              />{tr("자동 스크롤")}</label>
            <button onClick={() => save("csv")}>
              <Download size={14} /> CSV
            </button>
            <button onClick={() => save("txt")}>TXT</button>
          </div>
          <div className="row log-foot">
            <small>{tr("장치 대기 ")}{d.logPending ?? "—"}{tr("건 ")}{d.oldestLogSeconds>0 && tr("· 최장 ")+d.oldestLogSeconds+tr("초")}{tr(" · 한도 초과 유실")}{" "}
              {d.logDropped ?? "—"}{tr("건")}{" "}
              {d.logWriteError ? tr("· 로컬 저장 오류") : ""}
            </small>
            {admin ? (
              <>
                <label>{tr("보관 일수")}<input
                    type="number"
                    min="1"
                    max="365"
                    value={days ?? result.days}
                    onChange={(e) => change(e.target.value)}
                  />
                </label>
                <button
                  disabled={days == null || Number(days) === result.days}
                  onClick={retain}
                >{tr("보관 기간 적용")}</button>
              </>
            ) : (
              <small>{result.days}{tr("일 보관")}</small>
            )}
          </div>
        </>
      )}
    </article>
  );
}
