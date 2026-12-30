import { tr, locale } from "./i18n.mjs";
import { LogView } from "./log-view";
import { names as incidentNames } from "./monitor";
import { ChangeList, diffNodes } from "./flow-review";
import { Resources, Timeline } from "./insights";
import { DataTable, Empty, DeviceStatus } from "./console-ui";
import React, { useState } from "react";
import {
  Network,
  ArrowUpRight,
  Server,
  Radio,
  GitCompareArrows,
  ChevronRight,
  Search,
  Clock3,
  TriangleAlert,
} from "lucide-react";
const date = (x) => new Date(x).toLocaleString(locale());
export function Inspector({
  d,
  P,
  status,
  now,
  api,
  admin,
  canRegister,
  write,
  openEditor,
  toggleEditor,
  busy,
  apps,
  software,
  diagnostics,
}) {
  const [expanded, expand] = useState(false);
  const alarms = (d.incidents || [])
    .slice()
    .sort((a, b) => b.opened - a.opened);
  const facts = [
    ["연결 방식", d.transport || "—"],
    ["Agent 버전", d.agent || "—"],
    ["운영체제", d.os || "—"],
    ["아키텍처", d.arch || "—"],
    ["런타임 포트", d.port || "—"],
    ["최근 보고", d.seen ? date(d.seen) : "수신 전"],
    [
      "Agent 가동 시간",
      d.agentUptime == null
        ? "—"
        : Math.floor(d.agentUptime / 3600) +
          (locale()==="en-US"?"h ":"시간 ") +
          Math.floor((d.agentUptime % 3600) / 60) +
          (locale()==="en-US"?"m ":"분 ") +
          (d.agentUptime % 60) +
          (locale()==="en-US"?"s":"초"),
    ],
    ["실행 방식", d.runtimeDriver || d.driver || "process"],
    ...((d.runtimeDriver || d.driver) === "docker"
      ? [
          ["Docker 사양", d.runtimeSize || d.size],
          ["런타임 이미지", d.runtimeImage?.slice(0, 19) || "시작 대기"],
        ]
      : []),
    ...(d.online && d.runtimeStats
      ? [
          ["컨테이너 CPU", d.runtimeStats.cpu + "%"],
          ["메모리 한도 사용률", d.runtimeStats.ram + "%"],
          ["컨테이너 PID", d.runtimeStats.pids + " / 128"],
        ]
      : []),
    ["서버 재연결", d.reconnects == null ? "—" : d.reconnects + "회"],
    ["Node-RED 자동 재시작 시도", d.restarts == null ? "—" : d.restarts + "회"],
    [
      "로컬 상태 저장",
      d.stateError == null ? "—" : d.stateError ? "저장 실패" : "정상",
    ],
  ];
  return (
    <>
      <article className="device-head pane">
        <div className="row">
          <div>
            <small>
              {d.app} / {d.group}
            </small>
            <h2>{d.name}</h2>
          </div>
          <div className="row">
            {admin && (
              <button onClick={software}>{tr("소프트웨어 · ")}{apps.length}</button>
            )}
            <button onClick={() => P("플로우")}>{tr("플로우 관리")}</button>
            {write && !d.pendingApproval && (
              <button
                className="ts-button"
                disabled={busy || !d.online || !d.agent}
                onClick={d.editing ? openEditor : toggleEditor}
              >
                {d.editing ? tr("Node-RED 열기") : tr("개발 모드 시작")}{" "}
                <ArrowUpRight size={15} />
              </button>
            )}
          </div>
        </div>
        <div className="device-strip">
          {[
            ["런타임", d.redVersion ? "Node-RED " + d.redVersion : "—"],
            [
              "적용 / 목표",
              (d.current == null ? "—" : "v" + d.current) +
                " / v" +
                d.versions.length,
            ],
            [
              "Agent 가동 시간",
              d.agentUptime == null
                ? "—"
                : Math.floor(d.agentUptime / 3600) +
                  (locale()==="en-US"?"h ":"시간 ") +
                  Math.floor((d.agentUptime % 3600) / 60) +
                  "분",
            ],
            ["미해결 장애", alarms.filter((x) => !x.resolved).length + "건"],
          ].map(([label, value]) => (
            <div key={label}>
              <small>{tr(label)}</small>
              <b>{value}</b>
            </div>
          ))}
        </div>
        {(d.failure ||
          d.stateError ||
          d.diskLow ||
          d.cpuHigh ||
          d.ramHigh ||
          d.logWriteError ||
          !d.online) && (
          <p role="status">
            {[
              !d.online && "연결 대기 · 최근 보고 기준",
              d.failure,
              d.stateError && "로컬 상태 저장 실패",
              d.diskLow && "디스크 여유 부족",
              d.cpuHigh && "CPU 과부하",
              d.ramHigh && "메모리 부족",
              d.logWriteError && "로그 저장 실패",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        )}
      </article>
      <Resources key={d.id} {...{ d, now }} />
      {canRegister && !d.pendingApproval && (
        <LogView compact {...{ d, api, admin }} open={() => P("운영 로그")} />
      )}
      <div className="device-history">
        <article className="pane">
          <div className="row">
            <h2>{tr("배포 타임라인")}</h2>
            {d.versions.length > 4 && (
              <button className="link" onClick={() => expand(!expanded)}>
                {expanded ? tr("접기") : tr("전체 ") + d.versions.length + tr("건")}
              </button>
            )}
          </div>
          {!d.versions.length ? (
            <Empty title={tr("배포 이력이 없습니다")} />
          ) : (
            <Timeline
              items={d.versions
                .map((v, i) => ({ d, v, number: i + 1 }))
                .reverse()
                .slice(0, expanded ? undefined : 4)}
            />
          )}
        </article>
        <article className="pane">
          <div className="row">
            <h2>{tr("최근 장애")}</h2>
            <button className="link" onClick={() => P("모니터링")}>{tr("모니터링 →")}</button>
          </div>
          {!alarms.length ? (
            <Empty title={tr("기록된 장애가 없습니다")} />
          ) : (
            alarms.slice(0, 5).map((x) => (
              <div className="line" key={x.id}>
                <div className="row">
                  <b>{incidentNames[x.kind] || x.kind}</b>
                  <span
                    className={"outcome " + (x.resolved ? "success" : "failed")}
                  >
                    {x.resolved ? tr("해결") : tr("미해결")}
                  </span>
                </div>
                <p>{x.message}</p>
                <small>{date(x.opened)}</small>
              </div>
            ))
          )}
        </article>
      </div>
      <details className="device-facts">
        <summary>{tr("장치 정보 및 배포 상태")}</summary>
        <section className="pane">
          <article>
            <div className="row">
              <h2>
                <Server size={19} /> {d.name}
              </h2>
              <small>{d.hosted ? tr("로컬 호스팅") : tr("원격 장치")}</small>
            </div>
            <p>
              {d.app} / {d.group}
            </p>
            <div className="facts">
              {facts.map(([k, v]) => (
                <div key={k}>
                  <small>{tr(k)}</small>
                  <b>{tr(v)}</b>
                </div>
              ))}
            </div>
          </article>
          <aside>
            <h2>{tr("배포 상태")}</h2>
            <div className="versions">
              <span>{d.current == null ? "—" : "v" + d.current}</span>
              <ChevronRight />
              <span>v{d.versions.length}</span>
            </div>
            <small>{tr("최근 적용 / 목표 버전")}</small>
            <p>
              {d.stateError
                ? tr("상태 저장 실패 · 장치 디스크와 권한을 확인하세요.")
                : tr(d.failure) ||
                  (!d.online
                    ? tr("Agent의 새 보고를 기다리고 있습니다.")
                    : d.recovered
                      ? tr("로컬 저장본으로 복구됨 · ") + tr(status(d))
                      : tr(status(d)))}
            </p>
            <div className="row">
              <button className="ts-button" onClick={() => P("플로우")}>{tr("플로우 관리")}</button>
              <button onClick={() => P("운영 로그")}>{tr("로그 확인")}</button>
            </div>
          </aside>
        </section>
      </details>
      {diagnostics}
    </>
  );
}
export function Projects({ projects, devices, admin, U, select, status }) {
  const [key, set] = useState("");
  const active = projects.find((x) => x.name === key) || projects[0];
  const rows = devices.filter((d) => d.app === active?.name);
  return (
    <div className="projects">
      <article>
        <div className="row">
          <h2>{tr("프로젝트 ")}{projects.length}</h2>
          {admin && <button onClick={() => U("project")}>{tr("＋ 생성")}</button>}
        </div>
        {projects.map((x) => (
          <button
            className={"project " + (active === x ? "chosen" : "")}
            key={x.name}
            onClick={() => set(x.name)}
          >
            <Network size={17} />
            {x.name}
            <span>{devices.filter((d) => d.app === x.name).length}</span>
          </button>
        ))}
      </article>
      <article>
        {active ? (
          <>
            <h2>{active.name}</h2>
            <p>{tr("온라인 ")}{rows.filter((x) => x.online).length} / {rows.length}{tr("대 · 그룹 ")}{new Set(rows.map((d) => d.group)).size}{tr("개")}</p>
            {[...new Set(rows.map((d) => d.group))].map((g) => (
              <div key={g}>
                <h3>{g}</h3>
                {rows
                  .filter((x) => x.group === g)
                  .map((x) => (
                    <div key={x.id} className="line row">
                      <button className="link" onClick={() => select(x.id)}>
                        {x.name} <ArrowUpRight size={15} />
                      </button>
                      <DeviceStatus device={x} status={status} />
                      <small>{tr("목표 v")}{x.versions.length}</small>
                    </div>
                  ))}
              </div>
            ))}
            {!rows.length && <Empty title={tr("연결된 인스턴스가 없습니다")} />}
          </>
        ) : (
          <Empty title={tr("프로젝트가 없습니다")} />
        )}
      </article>
    </div>
  );
}
export function Compare({ d, snaps, load }) {
  const choices = [
    ...d.versions.map((v, i) => ({
      ...v,
      id: "v" + (i + 1),
      name: "배포 v" + (i + 1),
    })),
    ...snaps.map((x) => ({
      ...x,
      name: x.name + " · " + x.source + " · " + date(x.time),
    })),
  ];
  const [left, L] = useState(""),
    [right, R] = useState("");
  const a =
    choices.find((x) => x.id === left) ||
    choices[Math.max(0, d.versions.length - 1)];
  const b =
    choices.find((x) => x.id === right) ||
    choices.find(
      (x) => x.editorSequence && x.sourceId === d.id && x.id !== a?.id,
    ) ||
    choices.findLast((x) => x.id !== a?.id) ||
    a;
  if (!a)
    return (
      <article className="pane">{tr("플로우에서 스냅샷을 저장하거나 첫 버전을 배포하세요.")}</article>
    );
  const changes = diffNodes(a, b);
  return (
    <article className="pane">
      <h2>
        <GitCompareArrows size={20} />{tr(" 버전과 스냅샷 비교")}</h2>
      <div className="two">
        {[
          [a, L, "기준"],
          [b, R, "비교 대상"],
        ].map(([item, set, label]) => (
          <label key={label}>
            {tr(label)}
            <select value={item.id} onChange={(e) => set(e.target.value)}>
              {choices.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <small>
              {item.flows.length}{tr("개 노드 · ")}{item.profile || tr("기본 패키지")}
              {" · "}
              {item.healthPath || tr("프로세스 확인")} ·{" "}
              {item.env
                ? tr("환경변수 ") + Object.keys(item.env).length + tr("개")
                : tr("환경변수 미포함")}
            </small>
          </label>
        ))}
      </div>
      <div className="row">
        <p>{tr("추가 ")}{changes.filter((x) => !x[1]).length}{tr(" · 수정")}{" "}
          {changes.filter((x) => x[1] && x[2]).length}{tr(" · 삭제")}{" "}
          {changes.filter((x) => !x[2]).length}
        </p>
        <button onClick={() => load(b)}>{tr("비교 대상을 초안으로 열기")}</button>
      </div>
      <ChangeList changes={changes} />
    </article>
  );
}
export function Records({ logs, audit }) {
  const [q, Q] = useState(""),
    [level, S] = useState(""),
    [frozen, F] = useState(null);
  const rows = (frozen || logs || audit || []).filter(
    (x) =>
      JSON.stringify(x).toLowerCase().includes(q.toLowerCase()) &&
      (!level || String(x).toLowerCase().includes(level)),
  );
  return (
    <article className="pane">
      <div className="row">
        <h2>
          {audit ? tr("감사 기록") : tr("런타임 로그")} · {rows.length}{tr("건")}</h2>
        <input
          type="search"
          placeholder={audit ? tr("담당자, 대상, 작업 검색") : tr("로그 검색")}
          value={q}
          onChange={(e) => Q(e.target.value)}
        />
        {!audit && (
          <>
            <select
              aria-label={tr("로그 수준")}
              value={level}
              onChange={(e) => S(e.target.value)}
            >
              <option value="">{tr("전체 수준")}</option>
              {["error", "warn", "info", "debug"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
            <button onClick={() => F(frozen ? null : logs || [])}>
              {frozen ? tr("다시 수신") : tr("화면 고정")}
            </button>
          </>
        )}
      </div>
      {!rows.length ? (
        <Empty
          title={
            q || level
              ? tr("검색 결과가 없습니다")
              : audit
                ? tr("표시할 기록이 없습니다")
                : tr("표시할 로그가 없습니다")
          }
          reset={
            q || level
              ? () => {
                  Q("");
                  S("");
                }
              : undefined
          }
        />
      ) : audit ? (
        <DataTable
          title={tr("감사 기록")}
          headers={["시각", "담당자", "대상", "작업"]}
          rows={rows}
          cells={(x) => [date(x.time), <b>{x.actor}</b>, x.name, x.event]}
        />
      ) : (
        <pre>{rows.join("\n")}</pre>
      )}
    </article>
  );
}
