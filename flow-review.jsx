import { tr, locale } from "./i18n.mjs";
import React, { useState } from "react";
import { GitCompareArrows, ExternalLink, Copy, Download } from "lucide-react";
function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, canonical(v[k])]),
    );
  return v;
}
export function diffNodes(a, b) {
  const index = (x) => new Map(x.flows.map((n) => [n.id, n]));
  const before = index(a),
    after = index(b);
  return [...new Set([...before.keys(), ...after.keys()])]
    .map((id) => [id, before.get(id), after.get(id)])
    .filter(
      ([, x, y]) =>
        JSON.stringify(canonical(x)) !== JSON.stringify(canonical(y)),
    );
}
export function validFlow(flows) {
  return (
    Array.isArray(flows) &&
    flows.every(
      (n) =>
        typeof n?.id === "string" &&
        n.id &&
        typeof n.type === "string" &&
        n.type,
    ) &&
    flows.some((n) => n.type === "tab") &&
    new Set(flows.map((n) => n.id)).size === flows.length
  );
}
export function ChangeList({ changes }) {
  return (
    <div className="change-list">
      {changes.map(([id, x, y]) => {
        const node = y || x;
        const keys =
          x && y
            ? [...new Set([...Object.keys(x), ...Object.keys(y)])].filter(
                (k) =>
                  JSON.stringify(canonical(x[k])) !==
                  JSON.stringify(canonical(y[k])),
              )
            : [];
        return (
          <details key={id}>
            <summary>
              <span
                className={
                  "outcome " + (!x ? "success" : !y ? "failed" : "pending")
                }
              >
                {!x ? tr("추가") : !y ? tr("삭제") : tr("수정")}
              </span>
              {String(node.name || node.label || node.url || node.type)}{" "}
              <small> · {id}</small>
              {keys.length > 0 && <small> · {keys.join(", ")}</small>}
            </summary>
            <div className="two">
              {[x, y].map((n, i) => (
                <div key={i}>
                  <small>{i ? tr("변경 후") : tr("변경 전")}</small>
                  <pre>{n ? JSON.stringify(n, null, 2) : tr("없음")}</pre>
                </div>
              ))}
            </div>
          </details>
        );
      })}
    </div>
  );
}
function base(d) {
  const v = d.versions[d.current - 1];
  if (d.editing && d.online && d.applied === d.generation && validFlow(d.live))
    return { ...v, flows: d.live, name: "장치 편집본" };
  if (v)
    return {
      ...v,
      name: (d.editing ? "편집본 미확인 · " : "") + "최근 적용 v" + d.current,
    };
  if (d.versions.length)
    return {
      ...d.versions.at(-1),
      name: "적용 버전 미확인 · 최근 요청 v" + d.versions.length,
    };
  return { flows: [], name: "첫 배포 · 저장된 버전 없음" };
}
function Delta({ before, after }) {
  const changes = diffNodes(before, after);
  return (
    <>
      <div className="diff-counts">
        <span>{tr("추가 ")}{changes.filter((x) => !x[1]).length}</span>
        <span>{tr("수정 ")}{changes.filter((x) => x[1] && x[2]).length}</span>
        <span>{tr("삭제 ")}{changes.filter((x) => !x[2]).length}</span>
      </div>
      {[
        ["profile", "패키지", "기본 구성"],
        ["healthPath", "상태 확인", "프로세스 확인"],
      ].map(
        ([key, label, fallback]) =>
          (before[key] || "") !== (after[key] || "") && (
            <div className="config-diff" key={key}>
              {tr(label)} · {before[key] || fallback} → {after[key] || fallback}
            </div>
          ),
      )}
      {changes.length ? (
        <ChangeList changes={changes} />
      ) : (
        <small>{tr("노드 변경 없음")}</small>
      )}
    </>
  );
}
export function DeployReview({ targets, after, catalog = [] }) {
  const required = new Set(after.flows.map((n) => n.type));
  const types = (p) =>
    p.review?.inventory.flatMap((x) => x.types || []) ||
    p.packages.flatMap((x) =>
      x.startsWith("node-red-node-random@") ? ["random"] : [],
    );
  const selected = new Set(
    types(catalog.find((p) => p.name === after.profile) || { packages: [] }),
  );
  const missing = [...required].filter(
    (t) => !selected.has(t) && catalog.some((p) => types(p).includes(t)),
  );
  const providers = catalog.filter((p) =>
    types(p).some((t) => missing.includes(t)),
  );
  const [id, set] = useState(targets[0].id);
  const target = targets.find((x) => x.id === id),
    before = base(target);
  return (
    <div className="review-content">
      {targets.length > 1 && (
        <select
          aria-label={tr("검토 장치")}
          value={id}
          onChange={(e) => set(e.target.value)}
        >
          {targets.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} · {base(x).name}
            </option>
          ))}
        </select>
      )}
      {providers.length > 0 &&
        !providers.some((p) => p.name === after.profile) && (
          <p role="alert">
            {missing.join(", ")}{tr(" 노드의 패키지를 확인하세요. 관련 프로필 ·")}{" "}
            {providers.map((p) => p.name).join(", ")}
          </p>
        )}
      <b>{before.name}{tr(" → 초안")}</b>
      <Delta before={before} after={after} />
    </div>
  );
}
export function DraftCompare({ d, draft, profile, healthPath }) {
  const [version, set] = useState("");
  const [expanded, expand] = useState(false);
  let flows;
  try {
    if (expanded) flows = JSON.parse(draft);
  } catch {}
  const chosen = d.versions[Number(version) - 1];
  return (
    <details
      className="draft-diff"
      onToggle={(e) => expand(e.currentTarget.open)}
    >
      <summary>
        <GitCompareArrows size={17} />{tr(" 초안 변경사항 비교")}</summary>
      <select
        aria-label={tr("초안 비교 기준")}
        value={version}
        onChange={(e) => set(e.target.value)}
      >
        <option value="">{base(d).name}</option>
        {d.versions
          .map((v, i) => (
            <option key={i} value={i + 1}>{tr("배포 v")}{i + 1}
            </option>
          ))
          .reverse()}
      </select>
      {!expanded ? null : validFlow(flows) ? (
        <Delta
          before={chosen || base(d)}
          after={{ flows, profile, healthPath }}
        />
      ) : (
        <p>{tr("전체 플로우 배열과 노드 ID를 확인하세요.")}</p>
      )}
    </details>
  );
}
export function EditorTools({ d, draft, edit, ask, show, busy, open }) {
  const ready =
    d.online && d.applied === d.generation && d.status === "실행 중";
  const live = ready && validFlow(d.live) ? d.live : null;
  async function bring() {
    let flows;
    try {
      flows = JSON.parse(draft);
    } catch {}
    const message = validFlow(flows) ? (
      <>{tr("현재 초안을 장치 편집본으로 교체합니다. 패키지와 상태 확인 설정은 유지됩니다.")}</>
    ) : (
      "현재 초안의 형식이 잘못되어 비교할 수 없습니다. 가져오면 초안을 덮어씁니다."
    );
    if (
      await ask(
        tr("장치 편집본 가져오기"),
        message,
        tr("초안 교체"),
        true,
        [],
        undefined,
        validFlow(flows) ? (
          <div className="review-content">
            <b>{tr("콘솔 초안 → 장치 편집본")}</b>
            <Delta before={{ flows }} after={{ flows: live }} />
          </div>
        ) : null,
      )
    ) {
      edit(JSON.stringify(live, null, 2));
      show("success", tr("장치 편집본을 초안으로 가져왔습니다"));
    }
  }
  return (
    <div className="editor-tools">
      <button disabled={!ready || busy} className="ts-button" onClick={open}>
        <ExternalLink size={16} />{tr(" 편집기 열기")}</button>
      <button
        onClick={async () => {
          try {
            const flows = JSON.parse(draft);
            if (!validFlow(flows)) throw new SyntaxError();
            await navigator.clipboard.writeText(draft);
            show(
              "success",
              tr("초안 복사 완료"),
              tr("Node-RED의 Import 메뉴에서 붙여 넣으세요."),
            );
          } catch (e) {
            show(
              "error",
              e instanceof SyntaxError
                ? tr("초안 형식을 확인하세요.")
                : tr("클립보드 접근 권한을 확인하세요."),
            );
          }
        }}
      >
        <Copy size={15} />{tr(" 초안 복사")}</button>
      <button disabled={!live || busy} onClick={bring}>
        <Download size={15} />{tr(" 장치에서 초안 가져오기")}</button>
      <small>
        {!ready
          ? tr("장치가 실행 중일 때 편집기를 열 수 있습니다.")
          : live
            ? tr("최근 수신 ") + new Date(d.seen).toLocaleTimeString(locale())
            : tr("Agent에서 편집본을 기다리고 있습니다.")}
      </small>
    </div>
  );
}
