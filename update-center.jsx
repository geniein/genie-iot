import { tr, locale } from "./i18n.mjs";
import React, { useState, useEffect, useRef } from "react";
import {
  Search,
  RefreshCw,
  ArrowUpCircle,
  Layers,
  Loader,
  ShieldAlert,
  Server,
  Package,
  Box,
  ArrowUpRight,
} from "lucide-react";
import { useAsk } from "./dialogs";
import "./update-center.css";
const kinds = {
  agent: "Agent",
  runtime: "Node-RED",
  software: "실행 프로그램",
};
const glyph = { agent: Server, runtime: Box, software: Package };
const categories = [
  ["all", "전체 항목", Layers],
  ["ready", "업데이트 가능", ArrowUpCircle],
  ["running", "진행 중", Loader],
  ["failed", "실패·중단", ShieldAlert],
];
const key = (x) =>
  JSON.stringify([
    x.id,
    x.kind,
    x.title,
    x.generation,
    x.revision,
    x.release,
    x.current,
    x.version,
  ]);
const compatible = (a, b) =>
  a.kind !== "runtime" &&
  a.kind === b.kind &&
  a.app === b.app &&
  a.group === b.group &&
  a.release === b.release;
export function UpdateCenter({
  snapshot,
  team,
  api,
  run,
  busy,
  select,
  manage,
}) {
  const [rows, set] = useState([]),
    [q, search] = useState(""),
    [kind, filter] = useState(""),
    [state, choose] = useState("all"),
    [picked, pick] = useState([]),
    [error, fail] = useState(""),
    [stamp, time] = useState(0),
    [tick, refresh] = useState(0),
    [limit, more] = useState(30);
  const ask = useAsk();
  const signal = JSON.stringify([
    snapshot.revision,
    snapshot.devices
      .filter((d) => d.team === team)
      .map((d) => [
        d.id,
        d.online,
        d.status,
        d.agent,
        d.redVersion,
        d.failure,
        d.stateError,
        d.applied,
        d.current,
        d.managedUpdates,
        d.archiveCapable,
        d.releaseCapable,
        d.targetPlatform,
        d.targetArch,
      ]),
  ]);
  useEffect(() => {
    let alive = true,
      pending = false;
    async function read() {
      if (pending) return;
      pending = true;
      try {
        const result = await api("updates", { team, action: "list" });
        if (alive) {
          set(result);
          time(Date.now());
          fail("");
        }
      } catch (e) {
        if (alive) fail(e.message);
      } finally {
        pending = false;
      }
    }
    read();
    const timer = setInterval(read, 30000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [api, team, tick, signal]);
  const base = rows.filter(
    (x) =>
      (!kind || x.kind === kind) &&
      [x.name, x.app, x.group, x.title, x.current, x.version]
        .join(" ")
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
  );
  const visible = base.filter((x) => state === "all" || state === x.state);
  const selected = visible.filter((x) => picked.includes(key(x)) && x.eligible);
  const first = selected[0];
  function reset() {
    pick([]);
    more(30);
  }
  async function apply() {
    const notice = {
      agent:
        "즉시 한 대부터 시작합니다. 정상 확인 후 1분 간격으로 한 대씩 진행합니다. 작업 시간은 매일 60분입니다.",
      runtime:
        "선택한 공식 패키지로 전환하는 동안 런타임이 중지됩니다. 장치 데이터 백업 후 진행합니다.",
      software: "첫 장치가 실행 중으로 보고한 후 나머지 장치에 배포합니다.",
    };
    const targets = selected.map(
      ({
        id,
        kind,
        title,
        current,
        version,
        release,
        generation,
        revision,
        app,
        group,
      }) => ({
        id,
        kind,
        title,
        current,
        version,
        release,
        generation,
        revision,
        app,
        group,
      }),
    );
    if (
      await ask(
        first.title + tr(" 업데이트"),
        notice[first.kind],
        tr("업데이트 요청"),
        true,
        [
          ["프로젝트", first.app + " / " + first.group],
          ["대상", selected.length + "대"],
          ["목표 버전", first.version],
        ],
        undefined,
        <div className="up-confirm">
          {selected.map((x) => (
            <p key={x.id}>
              {x.name} · {x.current} → {x.version}
            </p>
          ))}
        </div>,
      )
    )
      run("updates", { team, action: "apply", targets }, () => {
        reset();
        refresh((n) => n + 1);
      });
  }
  return (
    <div className="up-center">
      <div className="up-toolbar">
        <label>
          <Search size={17} />
          <input
            type="search"
            placeholder={tr("장치, 프로젝트, 버전 검색")}
            aria-label={tr("업데이트 검색")}
            value={q}
            onChange={(e) => {
              search(e.target.value);
              reset();
            }}
          />
        </label>
        <select
          aria-label={tr("구성 요소")}
          value={kind}
          onChange={(e) => {
            filter(e.target.value);
            reset();
          }}
        >
          <option value="">{tr("모든 구성 요소")}</option>
          {Object.entries(kinds).map(([k, v]) => (
            <option key={k} value={k}>
              {tr(v)}
            </option>
          ))}
        </select>
        <button onClick={() => refresh((n) => n + 1)}>
          <RefreshCw size={15} />{tr(" 새로고침")}</button>
      </div>
      <div className="up-stats">
        {categories.map(([id, label, Icon]) => (
          <button
            key={id}
            aria-pressed={state === id}
            onClick={() => {
              choose(id);
              reset();
            }}
          >
            <span>
              <Icon size={17} />
              {tr(label)}
            </span>
            <strong>
              {base.filter((x) => id === "all" || x.state === id).length}
            </strong>
          </button>
        ))}
      </div>
      <article>
        <div className="up-bar">
          <div>
            <h2>{tr("장치별 버전")}</h2>
            <small>{tr("승인된 안정 릴리스와 준비된 공식 패키지 기준")}{" "}
              {stamp ? "· " + new Date(stamp).toLocaleTimeString(locale()) : ""}
            </small>
          </div>
          <div className="up-buttons">
            {picked.length > 0 && <button onClick={reset}>{tr("선택 해제")}</button>}
            <button
              className="ts-button"
              disabled={
                busy || !!error || !first || selected.length !== picked.length
              }
              onClick={apply}
            >{tr("선택 업데이트 (")}{selected.length})
            </button>
          </div>
        </div>
        {error && <p role="alert">{tr(error)}</p>}
        {picked.length !== selected.length && (
          <p role="alert">{tr("선택 항목의 상태가 변경됐습니다. 선택을 해제하고 다시 확인하세요.")}</p>
        )}
        {first && (
          <p>
            {first.kind === "runtime"
              ? tr("Node-RED는 한 대씩 전환합니다.")
              : tr("같은 프로젝트와 그룹에서 동일한 배포본을 사용하는 장치를 최대 100대까지 선택할 수 있습니다.")}
          </p>
        )}
        <div className="up-grid up-head">
          <span />
          <span>{tr("장치 / 그룹")}</span>
          <span>{tr("구성 요소")}</span>
          <span>{tr("현재 → 후보")}</span>
          <span>{tr("상태")}</span>
          <span>{tr("관리")}</span>
        </div>
        {visible.slice(0, limit).map((x) => {
          const checked = picked.includes(key(x)),
            Icon = glyph[x.kind];
          return (
            <div className="up-grid up-entry" key={key(x)}>
              <input
                type="checkbox"
                aria-label={x.name + " " + x.title + tr(" 선택")}
                checked={checked}
                disabled={
                  !checked &&
                  (!x.eligible ||
                    selected.length >= 100 ||
                    (first && !compatible(first, x)))
                }
                onChange={() =>
                  pick(
                    checked
                      ? picked.filter((k) => k !== key(x))
                      : [...picked, key(x)],
                  )
                }
              />
              <div>
                <button className="link" onClick={() => select(x.id)}>
                  {x.name}
                </button>
                <small>
                  {x.app} / {x.group}
                </small>
              </div>
              <b>
                <Icon size={16} />
                {x.title}
              </b>
              <div>
                {x.current || "—"}{" "}
                {x.version && <strong> → {x.version}</strong>}
              </div>
              <span className={"up-label " + x.state}>{x.detail}</span>
              <button
                className="up-go"
                aria-label={x.name + " " + x.title + tr(" 관리")}
                onClick={() => manage(x)}
              >
                <ArrowUpRight size={17} />
              </button>
            </div>
          );
        })}
        {!visible.length && (
          <p>
            {!stamp && !error
              ? tr("버전 확인 중…")
              : tr("조건에 맞는 항목이 없습니다.")}
          </p>
        )}
        {limit < visible.length && (
          <button onClick={() => more(limit + 30)}>{tr("더 보기 · ")}{visible.length - limit}{tr("개 남음")}</button>
        )}
      </article>
      <div className="up-buttons">
        {Object.entries(kinds).map(([kind, title]) => (
          <button key={kind} onClick={() => manage({ kind })}>
            {tr(title)}{tr(" 관리 ")}<ArrowUpRight size={15} />
          </button>
        ))}
      </div>
    </div>
  );
}

export function QuickFind({ tabs, devices, select, go }) {
  const ref = useRef(),
    input = useRef();
  const [q, set] = useState(""),
    [index, move] = useState(0);
  const items = [
    ...tabs.map((title) => ({ title:tr(title), detail:tr("메뉴"), open: () => go(title) })),
    ...devices.map((d) => ({
      title: d.name,
      detail: d.app + " / " + d.group,
      tags: d.tags,
      open: () => select(d.id),
    })),
  ].filter((x) =>
    [x.title, x.detail, ...(x.tags || [])]
      .join(" ")
      .toLowerCase()
      .includes(q.toLowerCase().trim()),
  );
  function open() {
    if (document.querySelector("dialog[open]")) return;
    set("");
    move(0);
    ref.current.showModal();
    input.current.focus();
  }
  useEffect(() => {
    function trigger(e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        open();
      }
    }
    window.addEventListener("keydown", trigger);
    return () => window.removeEventListener("keydown", trigger);
  }, []);
  function activate(x) {
    if (x) {
      ref.current.close();
      x.open();
    }
  }
  return (
    <>
      <button
        aria-label={tr("메뉴 및 장치 검색")}
        title={tr("빠른 검색 (⌘/Ctrl + K)")}
        onClick={open}
      >
        <Search size={16} />
      </button>
      <dialog
        ref={ref}
        className="up-search"
        aria-label={tr("빠른 검색")}
        onClick={(e) => {
          if (e.target === ref.current) ref.current.close();
        }}
      >
        <div>
          <div className="up-bar">
            <input
              ref={input}
              placeholder={tr("메뉴, 장치, 태그 검색")}
              value={q}
              onChange={(e) => {
                set(e.target.value);
                move(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  activate(items[index]);
                }
                if (["ArrowDown", "ArrowUp"].includes(e.key)) {
                  e.preventDefault();
                  const n = Math.max(
                    0,
                    Math.min(
                      items.length - 1,
                      index + (e.key === "ArrowDown" ? 1 : -1),
                    ),
                  );
                  move(n);
                  ref.current
                    .querySelectorAll(".up-hit")
                    [n]?.scrollIntoView({ block: "nearest" });
                }
              }}
            />
            <button onClick={() => ref.current.close()}>{tr("닫기")}</button>
          </div>
          <div key={q} className="up-results">
            {items.map((x, i) => (
              <button
                key={i}
                className="up-hit"
                aria-current={index === i}
                onClick={() => activate(x)}
              >
                {x.title}
                <small>{x.detail}</small>
              </button>
            ))}
            {!items.length && <p>{tr("검색 결과가 없습니다.")}</p>}
          </div>
        </div>
      </dialog>
    </>
  );
}
