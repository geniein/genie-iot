import { tr } from "./i18n.mjs";
import { analyze } from "./incident-analysis.mjs";
import { NotificationCenter } from "./notification-center.jsx";
import { History } from "./resource-history.jsx";
import { Control, matches, labels, Level } from "./control.jsx";
import { Empty } from "./console-ui";
import React, { useState } from "react";
export const names = {
  cpu: "CPU",
  ram: "메모리",
  disk: "디스크",
  reserve: "배포 여유 공간",
  watchdog: "런타임 무응답",
  runtime: "Node-RED",
  equipment: "현장 통신",
  storage: "상태 저장",
  http: "HTTP",
  offline: "연결 끊김",
};
export function incidents(devices) {
  return devices
    .flatMap((d) => d.incidents.map((e) => ({ ...e, d })))
    .sort((a, b) => b.opened - a.opened);
}
function Usage({ value, limit }) {
  if (!Number.isFinite(value)) return <span>—</span>;
  return (
    <div>
      <meter min="0" max="100" high={limit} optimum={0} value={value} />{" "}
      {value.toFixed(1)}%
    </div>
  );
}
function Probe({ d }) {
  const path = d.monitor.path;
  if (!path) return "사용 안 함";
  if (path !== d.versions.at(-1)?.healthPath) return "경로 변경 · 재설정 필요";
  if (!d.online || !d.running) return "검사 중지";
  if (!d.probeCapable) return "Agent 0.6 필요";
  if (d.applied !== d.generation || d.probePath !== path || !d.probeCode)
    return "검사 대기";
  return (
    <span
      className={
        "outcome " +
        (d.probeCode >= 200 && d.probeCode < 300 ? "success" : "failed")
      }
    >
      {d.probeCode === -1 ? tr("연결 실패") : d.probeCode} · {d.probeMs} ms
    </span>
  );
}
function Analysis({ e, fmt, select }) {
  const { rows, advice, seconds } = analyze(e.d, e);
  return (
    <section className="incident-analysis">
      <p>
        {e.resolved ? tr("복구 소요") : tr("경과 시간")} {Math.floor(seconds / 60)}{tr("분")}{" "}
        {seconds % 60}{tr("초 · ")}{tr(advice)}
      </p>
      <small>{tr("같은 장치에서 발생한 기록을 장애 전후 10분까지 표시합니다.")}</small>
      <ol>
        {rows.map(({ time, label }, i) => (
          <li key={i}>
            <small>{fmt(time)}</small><b>{tr(label)}</b>
          </li>
        ))}
      </ol>
      <button onClick={() => select(e.d.id)}>{tr("장치 상세 보기")}</button>
    </section>
  );
}
export function Monitor({
  initialId,
  notify,
  toggleNotify,
  devices: all,
  api,
  team,
  channels,
  select,
  fmt,
  run,
  busy,
  admin,
  canRegister,
}) {
  const [expanded, expandIncident] = useState(null);
  const [location, change] = useState([]);
  const devices = all.filter((d) => matches(d, location));
  const [filter, set] = useState("open");
  const [term, search] = useState(""),
    [page, setPage] = useState(0),
    [limit, expand] = useState(25);
  const matched = devices.filter((x) =>
    [x.name, x.app, x.group, x.hostName]
      .join(" ")
      .toLowerCase()
      .includes(term.trim().toLowerCase()),
  );
  const index = Math.min(page, Math.max(0, Math.ceil(matched.length / 25) - 1));
  const events = incidents(devices);
  const shown = events.filter(
    (e) => filter === "all" || (filter === "closed" ? e.resolved : !e.resolved),
  );
  return (
    <div className="monitor">
      {admin && (
        <NotificationCenter {...{ api, run, team, all, busy, fmt, names }} />
      )}
      <History {...{ devices, team, initialId, api, select }} />
      <Control
        {...{ all, devices, api, team, names, channels }}
        filter={location}
        set={(v) => {
          change(v);
          setPage(0);
          expand(25);
        }}
      />
      <article>
        <div className="row">
          <h2>{tr("장애 알림 · ")}{events.filter((e) => !e.resolved).length}{tr("건 진행 중")}</h2>
          <button onClick={toggleNotify}>{tr("이 탭에서 브라우저 알림 ")}{notify ? tr("끄기") : tr("켜기")}
          </button>
          <select
            value={filter}
            aria-label={tr("알림 필터")}
            onChange={(e) => set(e.target.value)}
          >
            <option value="open">{tr("진행 중")}</option>
            <option value="closed">{tr("해제됨")}</option>
            <option value="all">{tr("전체 이력")}</option>
          </select>
        </div>
        {!shown.length && (
          <Empty
            ok={filter === "open"}
            title={
              filter === "open"
                ? tr("진행 중인 장애가 없습니다")
                : tr("해당하는 장애 알림이 없습니다")
            }
            reset={filter === "closed" ? () => set("all") : undefined}
          />
        )}
        {shown.slice(0, limit).map((e) => (
          <div className="line" key={e.id}>
            <div className="row">
              <span
                className={
                  "outcome " +
                  (e.resolved ? "success" : e.actor ? "pending" : "failed")
                }
              >
                {e.resolved ? tr("해제") : e.actor ? tr("확인됨") : tr("미확인")}
              </span>
              <Level kind={e.kind} />
              <b>
                {e.d.name} · {tr(names[e.kind])}
              </b>
              <span>{e.message}</span>
              <button
                aria-expanded={expanded === e.id}
                onClick={() => expandIncident(expanded === e.id ? null : e.id)}
              >
                {expanded === e.id ? tr("분석 닫기") : tr("장애 분석")}
              </button>
              {!e.resolved && !e.acknowledged && canRegister && (
                <button
                  disabled={busy}
                  onClick={() => run("ack", { id: e.d.id, event: e.id })}
                >{tr("알림 확인")}</button>
              )}
            </div>
            <small>{tr("발생 ")}{fmt(e.opened)}{" "}
              {e.actor && " · " + e.actor + tr(" 확인 ") + fmt(e.acknowledged)}{" "}
              {e.resolved && tr(" · 해제 ") + fmt(e.resolved)}
            </small>
            {expanded === e.id && <Analysis {...{ e, fmt, select }} />}
          </div>
        ))}
        {shown.length > limit && (
          <button onClick={() => expand(limit + 25)}>{tr("장애 이력 더 보기 · ")}{shown.length - limit}{tr("건")}</button>
        )}
      </article>
      <article>
        <h2>{tr("실시간 장치 상태 · ")}{devices.filter((d) => d.online).length}/
          {devices.length}{tr(" 연결")}</h2>
        <p>{tr("Agent가 15초 동안 응답하지 않거나 자원 사용률이 30초 동안 임계값 이상이면 알립니다. 장치 이름을 누르면 최근 10분 추이를 볼 수 있습니다.")}</p>
        <div className="row monitor-pages">
          <input
            aria-label={tr("관제 장치 검색")}
            placeholder={tr("장치명, 앱, 그룹, 호스트 검색")}
            value={term}
            onChange={(e) => {
              search(e.target.value);
              setPage(0);
            }}
          />
          <small>
            {matched.length ? index * 25 + 1 : 0}–
            {Math.min(matched.length, index * 25 + 25)} / {matched.length}{tr("대")}</small>
          <button disabled={!index} onClick={() => setPage(index - 1)}>{tr("이전")}</button>
          <button
            disabled={(index + 1) * 25 >= matched.length}
            onClick={() => setPage(index + 1)}
          >{tr("다음")}</button>
        </div>
        {matched.slice(index * 25, index * 25 + 25).map((d) => {
          const rule = d.monitor,
            path = d.versions.at(-1)?.healthPath;
          return (
            <div key={d.id}>
              <div key={d.id} className="monitor-grid">
                <div>
                  <button onClick={() => select(d.id)}>{d.name}</button>
                  <small>
                    {[rule.factory, rule.line, rule.equipment]
                      .filter(Boolean)
                      .join(" / ") || d.app + " / " + d.group}
                  </small>
                </div>
                <div>
                  <small>CPU</small>
                  <Usage
                    value={d.online ? d.cpu : null}
                    limit={d.monitor.cpu}
                  />
                </div>
                <div>
                  <small>{tr("메모리")}</small>
                  <Usage
                    value={
                      d.online && d.total ? (100 * d.memory) / d.total : null
                    }
                    limit={d.monitor.ram}
                  />
                </div>
                <div>
                  <small>{tr("디스크")}</small>
                  <Usage value={d.online ? d.disk : null} limit={rule.disk} />
                </div>
                <div>
                  <small>HTTP</small>
                  <Probe d={d} />
                </div>
                <div>
                  <small>
                    {d.transport || rule.transport || "Agent"} ·{" "}
                    {d.online
                      ? tr("응답 중")
                      : rule.connected
                        ? tr("응답 없음")
                        : tr("대기")}
                  </small>
                  {d.reconnects > 0 && <small>{tr("재연결 ")}{d.reconnects}{tr("회")}</small>}
                  {d.seen ? fmt(d.seen) : "—"}
                </div>
              </div>
              {d.equipment?.length > 0 && (
                <div className="field-checks">
                  {d.equipment.map((x, i) => (
                    <span
                      className={
                        "outcome " +
                        (!d.online
                          ? "pending"
                          : ["ack", "connack", "tcp"].includes(x.state)
                            ? "success"
                            : "failed")
                      }
                      key={i}
                    >
                      {x.name} · {x.kind} ·{" "}
                      {d.online
                        ? tr({
                            ack: "ACK 수신",
                            tcp: "TCP 연결",
                            connack: "CONNACK 수신",
                            refused: "연결 거절",
                            invalid: "설정 오류",
                            unavailable: "응답 없음",
                          }[x.state]) +
                          " · " +
                          x.ms +
                          " ms"
                        : tr("측정 중지")}
                    </span>
                  ))}
                </div>
              )}
              <details className="line">
                <summary>
                  {d.online
                    ? tr(d.status)
                    : rule.connected
                      ? tr("오프라인")
                      : tr("연결 대기")}{" "}{tr("· 모니터링 설정")}</summary>
                {canRegister && (admin || !d.hosted) ? (
                  <form
                    className="row"
                    key={[
                      rule.cpu,
                      rule.ram,
                      rule.disk,
                      rule.factory,
                      rule.line,
                      rule.equipment,
                      rule.path,
                      path,
                    ].join(",")}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const f = new FormData(e.currentTarget);
                      run("monitor", {
                        id: d.id,
                        cpu: Number(f.get("cpu")),
                        ram: Number(f.get("ram")),
                        disk: Number(f.get("disk")),
                        factory: f.get("factory"),
                        line: f.get("line"),
                        equipment: f.get("equipment"),
                        path: f.has("watch") ? path : "",
                      });
                    }}
                  >
                    {["factory", "line", "equipment"].map((key, i) => (
                      <label key={key}>
                        {tr(labels[i])}
                        <input
                          name={key}
                          maxLength="64"
                          defaultValue={rule[key]}
                        />
                      </label>
                    ))}
                    {["cpu", "ram", "disk"].map((key) => (
                      <label key={key}>
                        {tr(names[key])} (%)
                        <input
                          required
                          type="number"
                          name={key}
                          min="1"
                          max="100"
                          defaultValue={rule[key]}
                        />
                      </label>
                    ))}
                    {path ? (
                      <label className="restore">
                        <input
                          name="watch"
                          type="checkbox"
                          defaultChecked={path === rule.path}
                        />{tr("10초마다 GET ")}{path}
                      </label>
                    ) : (
                      <small>{tr("배포 시 HTTP 상태 확인 경로를 지정하면 반복 검사를 켤 수 있습니다.")}</small>
                    )}
                    <button disabled={busy}>{tr("설정 저장")}</button>
                  </form>
                ) : (
                  <p>
                    CPU {rule.cpu}{tr("% · 메모리 ")}{rule.ram}%
                  </p>
                )}
              </details>
            </div>
          );
        })}
      </article>
    </div>
  );
}
