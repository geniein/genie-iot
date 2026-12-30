import { tr } from "./i18n.mjs";
import React, { useState } from "react";
import { Workflow } from "lucide-react";
export function Topology({ draft }) {
  const [tab, T] = useState(""),
    [node, N] = useState("");
  let nodes;
  try {
    nodes = JSON.parse(draft);
  } catch {
    return <p role="alert">{tr("JSON 문법을 확인하면 연결도가 표시됩니다.")}</p>;
  }
  if (
    !Array.isArray(nodes) ||
    nodes.some((n) => typeof n?.id !== "string" || typeof n.type !== "string")
  )
    return <p role="alert">{tr("노드 배열과 ID, 유형을 확인하세요.")}</p>;
  const tabs = nodes.filter((n) => n.type === "tab");
  const current = tabs.find((t) => t.id === tab) || tabs[0];
  if (!current) return <p>{tr("탭 노드를 추가하세요.")}</p>;
  const visible = nodes.filter(
    (n) => n.z === current.id && Number.isFinite(n.x) && Number.isFinite(n.y),
  );
  const byId = new Map(visible.map((n) => [n.id, n]));
  const selected = byId.get(node);
  const text = (n) => String(n.name || n.url || n.type);
  if (visible.length > 250)
    return <p>{tr("노드가 250개를 초과합니다. 상세 연결은 편집기에서 확인하세요.")}</p>;
  const minX = Math.min(...visible.map((n) => n.x)),
    minY = Math.min(...visible.map((n) => n.y));
  const x = (n) => 80 + (n.x - minX) * 1.1,
    y = (n) => 38 + n.y - minY;
  const width = Math.max(240, ...visible.map((n) => x(n) + 80)),
    height = Math.max(76, ...visible.map((n) => y(n) + 38));
  return (
    <div className="map">
      <div className="row">
        <b>
          <Workflow size={16} />{tr(" 초안 연결도")}</b>
        <select
          aria-label={tr("플로우 탭")}
          value={current.id}
          onChange={(e) => {
            T(e.target.value);
            N("");
          }}
        >
          {tabs.map((t) => (
            <option key={t.id} value={t.id}>
              {String(t.label || t.id)}
            </option>
          ))}
        </select>
      </div>
      <div className="canvas">
        {!visible.length ? (
          <p>{tr("좌표가 있는 노드가 없습니다.")}</p>
        ) : (
          <svg
            role="group"
            aria-label={tr("노드 연결도")}
            width={Math.min(5000, width)}
            height={Math.min(1000, height)}
            viewBox={"0 0 " + width + " " + height}
          >
            {visible.map((n) =>
              (Array.isArray(n.wires) ? n.wires.flat() : []).map((id, i) => {
                const t = byId.get(id);
                if (!t) return null;
                const ax = x(n) + 60,
                  bx = x(t) - 60,
                  bend = Math.max(34, (bx - ax) * 0.5);
                return (
                  <path
                    key={n.id + i}
                    d={
                      "M" +
                      ax +
                      " " +
                      y(n) +
                      " C " +
                      (ax + bend) +
                      " " +
                      y(n) +
                      " " +
                      (bx - bend) +
                      " " +
                      y(t) +
                      " " +
                      bx +
                      " " +
                      y(t)
                    }
                    fill="none"
                    stroke={
                      n === selected || t === selected
                        ? "var(--ui-accent, #007763)"
                        : "var(--ui-wire, #8da7b4)"
                    }
                    strokeWidth="2.5"
                  />
                );
              }),
            )}
            {visible.map((n) => (
              <g
                key={n.id}
                role="button"
                aria-label={text(n)}
                tabIndex={0}
                onClick={() => N(n.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    N(n.id);
                  }
                }}
                transform={"translate(" + x(n) + "," + y(n) + ")"}
              >
                <title>
                  {text(n)} · {n.type}
                </title>
                <rect
                  x="-60"
                  y="-19"
                  width="120"
                  height="38"
                  rx="7"
                  fill={
                    n === selected
                      ? "var(--ui-accent, #007763)"
                      : "var(--ui-raised, #fff)"
                  }
                  stroke="var(--ui-wire, #829ea8)"
                />
                <circle cx="-60" r="4" fill="var(--ui-muted, #41667a)" />
                <circle cx="60" r="4" fill="var(--ui-muted, #41667a)" />
                <text
                  y="5"
                  textAnchor="middle"
                  fontSize="13"
                  fill={
                    n === selected
                      ? "var(--ui-on-accent, white)"
                      : "var(--ui-ink, #172f40)"
                  }
                >
                  {text(n).length > 11 ? text(n).slice(0, 10) + "…" : text(n)}
                </text>
              </g>
            ))}
          </svg>
        )}
      </div>
      <small>
        {selected
          ? text(selected) + " · " + selected.type + " · ID " + selected.id
          : visible.length +
            tr("개 노드 · 노드를 선택하면 유형과 ID를 확인할 수 있습니다.")}
      </small>
    </div>
  );
}
