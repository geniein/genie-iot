import { tr } from "./i18n.mjs";
import React from "react";
import { Inbox, SearchX, CheckCircle2, Layers3 } from "lucide-react";

export function Empty({ title, children, reset, ok = false }) {
  const Icon = reset ? SearchX : ok ? CheckCircle2 : Inbox;
  return (
    <div className={"console-empty" + (ok ? " clear" : "")}>
      <Icon aria-hidden="true" size={22} />
      <b>{tr(title)}</b>
      {children && <p>{children}</p>}
      {reset && <button onClick={reset}>{tr("조건 초기화")}</button>}
    </div>
  );
}

export function DeviceStatus({ device: d, status, detail = false }) {
  const text = status(d);
  const tone = !d.online
    ? d.seen
      ? "offline"
      : "pending"
    : d.failure || d.stateError || /종료|실패|오류/.test(text)
      ? "failed"
      : d.applied !== d.generation
        ? "pending"
        : text === "실행 중"
          ? "success"
          : "idle";
  return (
    <span
      id={detail ? "status" : undefined}
      className={"outcome device-state " + tone}
    >
      {detail && d.online ? "● " : ""}
      {tr(text)}
    </span>
  );
}

export function DataTable({ title, headers, rows, cells }) {
  return (
    <table className="console-table" aria-label={tr(title)}>
      <thead>
        <tr>
          {headers.map((label) => (
            <th scope="col" key={label}>
              {tr(label)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={row.id ?? i}>
            {cells(row).map((value, index) => (
              <td key={headers[index]} data-label={tr(headers[index])}>
                <div>{value}</div>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function OverviewSkeleton() {
  const bars = (n) => Array.from({ length: n }, (_, i) => <i key={i} />);
  return (
    <div
      className="console-loading"
      role="status"
      aria-label={tr("콘솔 정보를 불러오는 중")}
    >
      <header>
        <strong>
          <Layers3 color="var(--rail-highlight)" size={24} /> Flow Platform
        </strong>
        {bars(1)}
      </header>
      <main aria-busy="true">
        <nav aria-hidden="true">{bars(10)}</nav>
        <div className="loading-heading">{bars(1)}</div>
        <article className="metrics">{bars(4)}</article>
        <section className="summary">
          <article>{bars(4)}</article>
          <article>{bars(4)}</article>
        </section>
        <article className="pane">{bars(3)}</article>
      </main>
    </div>
  );
}
