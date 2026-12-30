import { tr } from "./i18n.mjs";
import { Resources, Timeline } from "./insights";
import { Empty, DataTable } from "./console-ui";
import React from "react";
import {
  RefreshCw,Settings,CalendarClock,
  ListChecks,
  Bell,
  LayoutDashboard,
  Boxes,
  Server,
  Workflow,
  Library,
  GitBranch,
  Activity,
  SlidersHorizontal,
  History,
  Users,
  Network,
  PackageCheck,
  ArrowUpRight,
  Radio,
} from "lucide-react";
export const icons = [
  LayoutDashboard,
  Boxes,
  Server,
  Workflow,
  Library,
  GitBranch,
  Activity,
  SlidersHorizontal,
  History,
  CalendarClock,
  ListChecks,
  Bell,
  Users,
  Network,
  PackageCheck,Settings,RefreshCw,
];
export function Dashboard({
  devices: all,
  pipelines = [],
  d,
  choose,
  now,
  select,
  P,
  fmt,
}) {
  const [app, setApp] = React.useState(""),
    [group, setGroup] = React.useState(""),
    [filter, setFilter] = React.useState("all"),
    [limit, more] = React.useState(6);
  const scoped = all.filter((d) => !app || d.app === app),
    devices = scoped.filter((d) => !group || group === d.group);
  const enabled = devices.filter((d) => !d.disabled && !d.pendingApproval);
  const active = enabled
    .flatMap((d) =>
      (d.incidents || []).filter((x) => !x.resolved).map((x) => ({ ...x, d })),
    )
    .sort(
      (a, b) =>
        Number(!!a.acknowledged) - Number(!!b.acknowledged) ||
        b.opened - a.opened,
    );
  const ids = new Set(devices.map((d) => d.id));
  const running = pipelines.filter(
    (p) =>
      !p.completed &&
      !p.cancelled &&
      p.steps.some((s) => s.ids.some((id) => ids.has(id))),
  );
  const live = enabled.filter((d) => d.online);
  const blocked = enabled.filter(
    (d) => d.failure || d.status === "프로세스 종료",
  );
  const missing = enabled.filter((d) => !d.online);
  const pending = enabled.filter(
    (d) => d.versions.length && d.current !== d.versions.length,
  );
  const releases = devices
    .flatMap((d) => d.versions.map((v, i) => ({ v, d, number: i + 1 })))
    .sort((a, b) => b.v.time - a.v.time)
    .slice(0, 6);
  const choices = {
    all: [
      ...new Set([
        ...active.map((x) => x.d),
        ...blocked,
        ...missing,
        ...pending,
      ]),
    ],
    incident: [...new Set(active.map((x) => x.d))],
    missing,
    pending,
  };
  const alerts = choices[filter];
  function drill(value) {
    setFilter(value);
    more(6);
    document
      .getElementById("operations-status")
      ?.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  const open = (id, page) => {
    choose(id);
    P(page);
  };
  const options = (rows, key) =>
    [...new Set(rows.map((d) => d[key]).filter(Boolean))].map((x) => (
      <option key={x}>{x}</option>
    ));
  const focus = devices.find((x) => x.id === d?.id) || devices[0];
  return (
    <>
      <article className="fleet-pulse">
        <div className="row">
          <h2>{tr("통합 관제")}</h2>
          <select
            aria-label={tr("관제 앱")}
            value={app}
            onChange={(e) => {
              const match = all.find(
                (d) => !e.target.value || d.app === e.target.value,
              );
              if (match) choose(match.id);
              setApp(e.target.value);
              setGroup("");
              more(6);
            }}
          >
            <option value="">{tr("전체 앱")}</option>
            {options(all, "app")}
          </select>
          <select
            aria-label={tr("관제 그룹")}
            value={group}
            onChange={(e) => {
              const match = scoped.find(
                (d) => !e.target.value || d.group === e.target.value,
              );
              if (match) choose(match.id);
              setGroup(e.target.value);
              more(6);
            }}
          >
            <option value="">{tr("전체 그룹")}</option>
            {options(scoped, "group")}
          </select>
        </div>
        <div className="pulse-grid">
          <button onClick={() => drill("incident")}>
            <small>{tr("열린 장애 · 미확인 ")}{active.filter((x) => !x.acknowledged).length}{tr("건")}</small>
            <b>{active.length}{tr("건")}</b>
          </button>
          <button onClick={() => drill("missing")}>
            <small>{tr("온라인 비율 · 운영 대상 ")}{enabled.length}{tr("대")}</small>
            <b>
              {enabled.length
                ? ((100 * live.length) / enabled.length).toFixed(1) + "%"
                : "—"}
            </b>
          </button>
          <button onClick={() => drill("pending")}>
            <small>{tr("최근 24시간 배포 · 성공 / 전체")}</small>
            <b>
              {(() => {
                const v = devices.flatMap((x) =>
                  x.versions.filter((y) => y.time >= now - 86400000),
                );
                return (
                  v.filter((y) => y.outcome === "success").length +
                  " / " +
                  v.length
                );
              })()}
            </b>
          </button>
        </div>
        {running.slice(0, 4).map((p) => (
          <div key={p.id} className="row">
            <button
              className="link"
              onClick={() =>
                open(
                  p.steps.flatMap((s) => s.ids).find((id) => ids.has(id)),
                  "파이프라인",
                )
              }
            >
              {p.name} ↗
            </button>
            <progress
              aria-label={p.name}
              value={p.steps.filter((s) => s.completed).length}
              max={p.steps.length}
            />
            <small>
              {p.steps.find((s) => !s.completed)?.group} ·{" "}
              {p.steps.find((s) => !s.completed)?.results
                ? tr("결과 확인 중")
                : tr("승인 대기")}
            </small>
          </div>
        ))}
      </article>
      <article className="metrics">
        {[
          ["전체 인스턴스", devices],
          ["온라인", live],
          ["연결 대기 · 끊김", missing],
          ["배포 확인 필요", pending],
        ].map(([label, rows], i) => (
          <div key={label}>
            <small>{tr(label)}</small>
            <b>{rows.length}</b>
            <div className={"meter m" + i}>
              <i
                style={{
                  width: (100 * rows.length) / (devices.length || 1) + "%",
                }}
              />
            </div>
          </div>
        ))}
      </article>

      <section className="summary" id="operations-status">
        <article>
          <div className="row">
            <h2>{tr("운영 상태")}</h2>
            <button onClick={() => P("인스턴스")}>{tr("전체 보기 ")}<ArrowUpRight size={15} />
            </button>
          </div>
          <div className="row">
            {Object.entries({
              all: "전체",
              incident: "장애",
              missing: "연결 끊김",
              pending: "배포 대기",
            }).map(([k, v]) => (
              <button
                key={k}
                aria-pressed={filter === k}
                onClick={() => {
                  setFilter(k);
                  more(6);
                }}
              >
                {tr(v)} {choices[k].length}
              </button>
            ))}
          </div>
          {!devices.length && (
            <Empty title={tr("연결된 장치가 없습니다")}>{tr("인스턴스를 등록하면 장치 상태를 확인할 수 있습니다.")}</Empty>
          )}
          {!alerts.length && !!devices.length && (
            <Empty ok title={tr("확인이 필요한 장치가 없습니다")} />
          )}
          {alerts.slice(0, limit).map((d) => (
            <div key={d.id} className="line">
              <button className="link" onClick={() => select(d.id)}>
                {d.name} <ArrowUpRight size={15} />
              </button>{" "}
              <small>
                {d.app} / {d.group}
              </small>
              <p>
                {active.find((e) => e.d.id === d.id)?.message ||
                  tr(d.failure) ||
                  (!d.online
                    ? d.seen
                      ? tr("마지막 연결 ") + fmt(d.seen)
                      : tr("Agent 보고가 없습니다. 장치에서 실행 상태와 연결 주소를 확인하세요.")
                    : d.status === "프로세스 종료"
                      ? tr("프로세스 종료 · 운영 로그를 확인하세요.")
                      : tr("목표 버전 v") + d.versions.length + tr(" 적용 대기"))}
              </p>
              <button className="link" onClick={() => open(d.id, "모니터링")}>{tr("자원 추이 및 장애 보기 ↗")}</button>
            </div>
          ))}
          {alerts.length > limit && (
            <button onClick={() => more(limit + 10)}>{tr("더 보기")}</button>
          )}
        </article>
        <article>
          <h2>{tr("최근 배포 타임라인")}</h2>
          {!releases.length && (
            <Empty title={tr("배포 이력이 없습니다")}>{tr("최근 요청이 여기에 표시됩니다.")}</Empty>
          )}
          <Timeline items={releases} select={select} />
        </article>
      </section>
      {focus && (
        <Resources {...{ d: focus, devices, choose, now }} open={select} />
      )}
      <article className="pane">
        <div className="row">
          <h2>{tr("장치 리소스")}</h2>
          <small>
            <Radio size={15} />{tr(" 최근 보고 기준")}</small>
        </div>
        {live.length ? (
          <DataTable
            title={tr("장치 리소스")}
            headers={["인스턴스", "운영체제", "CPU", "메모리"]}
            rows={live}
            cells={(d) => [
              <button className="link" onClick={() => select(d.id)}>
                {d.name}
              </button>,
              d.os || "—",
              ...[d.cpu, d.total ? (100 * d.memory) / d.total : null].map(
                (n) =>
                  Number.isFinite(n) ? (
                    <>
                      {Math.round(n)}%
                      <div className="meter">
                        <i
                          style={{ width: Math.min(100, Math.max(0, n)) + "%" }}
                        />
                      </div>
                    </>
                  ) : (
                    "—"
                  ),
              ),
            ]}
          />
        ) : (
          <Empty title={tr("온라인 장치가 없습니다")}>{tr("연결되면 CPU와 메모리 사용률이 표시됩니다.")}</Empty>
        )}
      </article>
    </>
  );
}
