import { tr } from "./i18n.mjs";
import React, { useState } from "react";
import { matchesGroup, parseTags, targetList } from "./device-groups.mjs";
import { useAsk } from "./dialogs";
export function DeviceGroups({ team, devices, rules, run, busy }) {
  const [selected, pick] = useState(""),
    [app, setApp] = useState(""),
    [group, setGroup] = useState(""),
    [tags, tag] = useState("");
  const d = devices.find((x) => x.id === selected) || devices[0];
  const ask = useAsk();
  const send = (action, fields, cb) =>
    run("device-groups", { action, team, ...fields }, cb);
  const options = (k) =>
    [...new Set(devices.map((d) => d[k]).filter(Boolean))].map((x) => (
      <option key={x}>{x}</option>
    ));
  const preview = { team, app, group, tags: parseTags(tags) };
  const list = (rule) => devices.filter((d) => matchesGroup(d, rule));
  const title = (rows) =>
    rows.map((x) => x.name + " (" + x.app + " / " + x.group + ")").join(", ");
  return (
    <details className="group-tools">
      <summary>{tr("태그 및 동적 그룹 · ")}{rules.length}{tr("개")}</summary>
      <div className="ops-cols">
        {d && (
          <form
            className="ops-form"
            key={JSON.stringify([d.id, d.tags])}
            onSubmit={(e) => {
              e.preventDefault();
              send("tags", {
                id: d.id,
                previous: d.tags || [],
                tags: parseTags(e.currentTarget.elements.tags.value),
              });
            }}
          >
            <h3>{tr("장치 태그")}</h3>
            <label>{tr("태그 편집 장치")}<select value={d.id} onChange={(e) => pick(e.target.value)}>
                {devices.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} · {x.app} / {x.group}
                  </option>
                ))}
              </select>
            </label>
            <label>{tr("태그 목록")}<input
                name="tags"
                defaultValue={d.tags?.join(", ")}
                placeholder={tr("예: 울산, 1라인")}
              />
            </label>
            <small>{tr("쉼표로 구분합니다. 비워서 저장하면 태그를 모두 제거합니다.")}</small>
            <button disabled={busy}>{tr("태그 저장")}</button>
          </form>
        )}
        <form
          className="ops-form"
          onSubmit={(e) => {
            e.preventDefault();
            const f = e.currentTarget;
            send("create", { ...preview, name: f.elements.title.value }, () => {
              f.reset();
              setGroup("");
              setApp("");
              tag("");
            });
          }}
        >
          <h3>{tr("동적 그룹 만들기")}</h3>
          <input
            required
            aria-label={tr("동적 그룹 이름")}
            name="title"
            placeholder={tr("동적 그룹 이름")}
            maxLength={64}
          />
          <select
            aria-label={tr("대상 앱 조건")}
            value={app}
            onChange={(e) => setApp(e.target.value)}
          >
            <option value="">{tr("모든 앱")}</option>
            {options("app")}
          </select>
          <select
            aria-label={tr("대상 그룹 조건")}
            value={group}
            onChange={(e) => setGroup(e.target.value)}
          >
            <option value="">{tr("모든 기존 그룹")}</option>
            {options("group")}
          </select>
          <input
            aria-label={tr("필수 태그")}
            placeholder={tr("필수 태그 · 쉼표 구분")}
            value={tags}
            onChange={(e) => tag(e.target.value)}
          />
          <small>{tr("모든 조건 충족 · ")}{list(preview).length}{tr("대 · 사용 중지 및 승인 대기 제외")}</small>
          <button
            className="ts-button"
            disabled={busy || !(app || group || preview.tags.length)}
          >{tr("동적 그룹 저장")}</button>
        </form>
      </div>
      {rules.map((r) => {
        const rows = list(r);
        return (
          <div key={r.id} className="line">
            <div className="row">
              <b>
                {r.name} · {rows.length}{tr("대")}</b>
              <small>{tr("온라인 ")}{rows.filter((x) => x.online).length}{tr("대 ·")}{" "}
                {[r.app, r.group, ...r.tags].filter(Boolean).join(" / ")}
              </small>
            </div>
            <p>{title(rows) || tr("일치하는 장치가 없습니다.")}</p>
            <div className="row">
              {Object.entries({
                start: "시작",
                restart: "재시작",
                stop: "중지",
                delete: "그룹 삭제",
              }).map(([action, label]) => (
                <button
                  key={action}
                  disabled={busy || (!rows.length && action !== "delete")}
                  onClick={async () => {
                    const del = action === "delete";
                    if (
                      await ask(
                        r.name + " · " + tr(label),
                        del
                          ? tr("그룹 규칙만 삭제합니다. 장치와 기존 배포는 유지됩니다.")
                          : rows.length +
                              tr("대의 Node-RED에 적용합니다. 오프라인 장치는 재연결 후 반영됩니다. ") +
                              title(rows),
                        label,
                        action !== "start",
                      )
                    )
                      send(action, { id: r.id, targets: targetList(rows) });
                  }}
                >
                  {tr(label)}
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </details>
  );
}
