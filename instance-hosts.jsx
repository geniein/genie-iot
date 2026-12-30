import { tr } from "./i18n.mjs";
import { ChangeList, diffNodes } from "./flow-review.jsx";
import React, { useState, useEffect } from "react";
import { Server, Download, Plus, Trash2 } from "lucide-react";
import { useAsk } from "./dialogs";
const row = (port) => ({ port, name: "", mode: "monitor" });
function download(manifest) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.download = "instances.json";
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
export function InstanceHosts({ scope, api, run, busy, fmt, data }) {
  const [rows, set] = useState([row(1880)]),
    [list, show] = useState([]),
    [error, fail] = useState(""),
    [file, save] = useState(null),
    [name, rename] = useState(""),
    [app, project] = useState("기본 앱");
  const ask = useAsk();
  const [importError, invalid] = useState("");
  async function load(e) {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      if (file.size > 262144) throw Error();
      const discovery = JSON.parse(await file.text());
      const ports = [
        ...new Set(
          discovery.processes
            .map((x) => x.port)
            .filter((v) => Number.isInteger(v) && v >= 1024 && v <= 65535),
        ),
      ];
      if (!ports.length || ports.length > 32) throw Error();
      if (
        !(await ask(
          tr("탐색 결과 가져오기"),
          ports.length +
            tr("개 포트를 관찰 전용으로 불러옵니다. 현재 입력한 인스턴스 목록이 바뀝니다."),
          tr("가져오기"),
        ))
      )
        return;
      set(ports.map((port) => ({ ...row(port), name: "Node-RED " + port })));
      invalid("");
    } catch {
      invalid(
        "포트를 확인할 수 없습니다. 탐색 결과를 확인하거나 직접 입력하세요.",
      );
    }
  }
  useEffect(() => {
    let alive = true,
      timer;
    async function poll() {
      try {
        const r = await api("hosts", { action: "list", team: scope });
        if (alive) {
          show(r.hosts);
          fail("");
        }
      } catch (e) {
        if (alive) fail(e.message);
      }
      if (alive) timer = setTimeout(poll, 3000);
    }
    poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [scope, data.revision]);
  function change(i, field, value) {
    set(rows.map((x, n) => (i === n ? { ...x, [field]: value } : x)));
  }
  async function submit(e) {
    e.preventDefault();
    const count = rows.filter((x) => x.mode === "managed").length;
    if (
      !(await ask(
        tr("호스트 등록"),
        name +
          tr(" · 기존 설치 관찰 ") +
          (rows.length - count) +
          tr("개, 신규 관리 ") +
          count +
          tr("개. Agent 실행 시 관리 포트에는 새 런타임이 시작됩니다."),
        tr("등록"),
      ))
    )
      return;
    run(
      "hosts",
      {
        action: "create",
        team: scope,
        name,
        app,
        instances: rows.map((x) => ({ ...x, port: Number(x.port) })),
      },
      (r) => {
        save(r.manifest);
        rename("");
        set([row(1880)]);
      },
    );
  }
  return (
    <>
      <article className="ops-form host-create">
        <h2>
          <Server size={19} />{tr(" 호스트 등록")}</h2>
        {file ? (
          <>
            <strong>{tr("Agent 설정 파일이 준비됐습니다.")}</strong>
            <p>{tr("인스턴스별 인증 키가 포함됩니다. 지금 내려받아 해당 장치에 안전하게 보관하세요. 화면을 벗어나면 다시 받을 수 없습니다.")}</p>
            <button className="ts-button" onClick={() => download(file)}>
              <Download size={15} />{tr(" instances.json 저장")}</button>
            <code>flow-agent --instances instances.json</code>
            <button
              onClick={async () => {
                if (
                  await ask(
                    tr("설정 파일 닫기"),
                    tr("설정 파일을 저장했는지 확인하세요."),
                    tr("닫기"),
                  )
                )
                  save(null);
              }}
            >{tr("저장 완료")}</button>
          </>
        ) : (
          <form onSubmit={submit} className="ops-form">
            <label>{tr("호스트 이름")}<input
                required
                maxLength="64"
                value={name}
                placeholder={tr("예: 조립 1호기")}
                onChange={(e) => rename(e.target.value)}
              />
            </label>
            <label>{tr("애플리케이션")}<input
                required
                maxLength="64"
                value={app}
                onChange={(e) => project(e.target.value)}
              />
            </label>
            <small>{tr("기존 Node-RED는 관찰 전용으로 등록하세요. Agent가 로컬 포트의 TCP 응답만 확인합니다. 신규 관리는 비어 있는 포트에 별도 데이터 디렉터리를 생성합니다.")}</small>
            <details>
              <summary>{tr("현장 탐색 결과 가져오기")}</summary>
              <p>{tr("현장 장치에서 아래 명령을 실행하고 생성된 JSON을 선택하세요. 포트 목록만 가져옵니다.")}</p>
              <code>flow-agent --discover &gt; discovery.json</code>
              <input
                aria-label={tr("탐색 결과 파일")}
                type="file"
                accept=".json"
                onChange={load}
              />
              {importError && <p role="alert">{tr(importError)}</p>}
            </details>
            {rows.map((x, i) => (
              <div className="host-slot" key={i}>
                <div className="row">
                  <strong>{tr("인스턴스 ")}{i + 1}</strong>
                  {rows.length > 1 && (
                    <button
                      type="button"
                      aria-label={i + 1 + tr("번 삭제")}
                      onClick={() => set(rows.filter((_, n) => n !== i))}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
                <div className="two">
                  <label>{tr("이름")}<input
                      required
                      maxLength="64"
                      value={x.name}
                      onChange={(e) => change(i, "name", e.target.value)}
                    />
                  </label>
                  <label>{tr("포트")}<input
                      type="number"
                      min={1024}
                      max={65535}
                      required
                      value={x.port}
                      onChange={(e) => change(i, "port", e.target.value)}
                    />
                  </label>
                </div>
                <select
                  aria-label={tr("관리 모드 ") + (i + 1)}
                  value={x.mode}
                  onChange={(e) => change(i, "mode", e.target.value)}
                >
                  <option value="monitor">{tr("관찰 전용 · 기존 설치")}</option>
                  <option value="managed">{tr("신규 관리 · 전용 런타임")}</option>
                </select>
              </div>
            ))}
            <button
              type="button"
              disabled={rows.length >= 32}
              onClick={() =>
                set([
                  ...rows,
                  row(Math.max(...rows.map((x) => Number(x.port))) + 1),
                ])
              }
            >
              <Plus size={15} />{tr(" 인스턴스 추가")}</button>
            <button className="ts-button" disabled={busy}>{tr("호스트 등록")}</button>
          </form>
        )}
      </article>
      <article className="host-inventory">
        <FlowTransfer
          key={scope}
          devices={data.devices.filter(
            (d) => d.team === scope && !d.disabled && !d.pendingApproval,
          )}
          {...{ busy, run, fmt }}
        />
        <h2>{tr("호스트 ")}{list.length}{tr("대 · 인스턴스")}{" "}
          {list.reduce((n, h) => n + h.instances.length, 0)}{tr("개")}</h2>
        {error && <p role="alert">{tr(error)}</p>}
        {!list.length && !error && (
          <>
            <p>{tr("현장 장치에서 기존 설치와 프로세스를 먼저 확인하세요.")}</p>
            <code>flow-agent --discover</code>
          </>
        )}
        {list.map((h) => (
          <section key={h.id} className="host-group">
            <div className="row">
              <Server size={18} />
              <strong>{h.name}</strong>
              <small>{h.instances.length}{tr("개")}</small>
            </div>
            {h.instances.map((x) => (
              <div className="line" key={x.id}>
                <div className="row">
                  <strong>{x.name}</strong>
                  <code>:{x.port}</code>
                  <span
                    className={"outcome " + (x.online ? "success" : "pending")}
                  >
                    {x.removed
                      ? tr("폐기됨")
                      : x.disabled
                        ? tr("사용 중지")
                        : x.online
                          ? tr(x.status)
                          : tr("오프라인")}
                  </span>
                </div>
                <small>
                  {x.mode === "monitor" ? tr("관찰 전용") : tr("신규 관리")} · Node-RED{" "}
                  {x.redVersion || tr("버전 미확인")} · Agent {x.agent || tr("미연결")}
                </small>
                {x.mode === "managed" &&
                  data.devices
                    .filter((d) => d.id === x.id)
                    .map((d) => (
                      <details key={d.id}>
                        <summary>{tr("현재 v")}{d.current || 0} · CPU{" "}
                          {d.processCpu?.toFixed(1) ?? "—"}{tr("% · 메모리")}{" "}
                          {d.processBytes
                            ? Math.round(d.processBytes / 1048576) + " MiB"
                            : "—"}
                        </summary>
                        <p>{tr("환경변수 이름 ·")}{" "}
                          {Object.keys(d.env || {}).join(", ") || tr("없음")}
                        </p>
                        <p>{tr("패키지 ·")}{" "}
                          {d.packageInventory
                            ?.map((p) => p.name + "@" + p.version)
                            .join(", ") || tr("보고 없음")}
                        </p>
                        <div className="row">
                          {Object.entries({
                            start: "시작",
                            stop: "중지",
                            restart: "재시작",
                          }).map(([action, title]) => (
                            <button
                              key={action}
                              disabled={busy || d.disabled || d.pendingApproval}
                              onClick={async () => {
                                if (
                                  await ask(
                                    tr("인스턴스 ") + tr(title),
                                    d.name + " · :" + x.port,
                                    title,
                                  )
                                )
                                  run("command", {
                                    id: d.id,
                                    expected: { [d.id]: d.generation },
                                    action,
                                  });
                              }}
                            >
                              {tr(title)}
                            </button>
                          ))}
                        </div>
                      </details>
                    ))}
                {x.seen && <small>{tr("마지막 보고 ")}{fmt(x.seen)}</small>}
              </div>
            ))}
            {h.instances.every((x) => x.mode === "monitor" || x.removed) && (
              <button
                disabled={busy}
                onClick={async () => {
                  if (
                    await ask(
                      tr("호스트 등록 해제"),
                      h.name +
                        tr("의 관찰 키를 폐기합니다. 기존 Node-RED는 계속 실행됩니다."),
                      tr("등록 해제"),
                      true,
                    )
                  )
                    run("hosts", { team: scope, id: h.id, action: "remove" });
                }}
              >{tr("등록 해제")}</button>
            )}
          </section>
        ))}
      </article>
    </>
  );
}

function FlowTransfer({ devices, run, busy, fmt }) {
  const ask = useAsk();
  const [from, setFrom] = useState(""),
    [to, setTo] = useState(""),
    [version, setVersion] = useState(""),
    [baseline, setBaseline] = useState("");
  const src = devices.find((d) => d.id === from),
    dst = devices.find((d) => d.id === to);
  const n = Number(version || src?.current || src?.versions.length);
  const targetN = Number(baseline || dst?.current || dst?.versions.length);
  const v = src?.versions[n - 1],
    base = dst?.versions[targetN - 1],
    latest = dst?.versions.at(-1),
    copy = latest?.clone;
  const changes = React.useMemo(
    () => (v && dst ? diffNodes(base || { flows: [] }, v) : []),
    [base, v, !!dst],
  );
  const expected =
    src && dst ? { [from]: src.generation, [to]: dst.generation } : {};
  const ready =
    src?.online &&
    dst?.online &&
    copy?.id === from &&
    copy.version === n &&
    copy.generation === src.generation &&
    src.current === n &&
    dst.current === dst.versions.length &&
    latest.outcome === "success" &&
    src.running &&
    dst.running;
  const label = (d) => d.name + " · " + d.app + (d.port ? " · :" + d.port : "");
  const options = (d) =>
    d.versions
      .map((x, i) => (
        <option key={i} value={i + 1}>
          v{i + 1} · {fmt(x.time)}
        </option>
      ))
      .reverse();
  return (
    <details className="ops-form transfer-review">
      <summary>{tr("플로우 버전 비교 · 복제 · 이전")}</summary>
      <label>{tr("원본 인스턴스")}<select
          value={from}
          onChange={(e) => {
            setFrom(e.target.value);
            setVersion("");
            setTo("");
            setBaseline("");
          }}
        >
          <option value="">{tr("원본 선택")}</option>
          {devices
            .filter((d) => d.versions.length)
            .map((d) => (
              <option value={d.id} key={d.id}>
                {label(d)}
              </option>
            ))}
        </select>
      </label>
      {src && (
        <>
          <label>{tr("복제할 버전")}<select
              value={version}
              onChange={(e) => setVersion(e.target.value)}
            >
              <option value="">{tr("현재 기준 v")}{src.current || src.versions.length}
              </option>
              {options(src)}
            </select>
          </label>
          <label>{tr("비교 대상")}<select
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                setBaseline("");
              }}
            >
              <option value="">{tr("대상 선택")}</option>
              {devices.map((d) => (
                <option value={d.id} key={d.id}>
                  {d === src ? tr("동일 장치 · 이력 비교") : label(d)}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      {src && dst && v && (
        <>
          {dst.versions.length > 0 && (
            <label>{tr("비교 기준 버전")}<select
                value={baseline}
                onChange={(e) => setBaseline(e.target.value)}
              >
                <option value="">{tr("대상 기준 v")}{dst.current || dst.versions.length}
                </option>
                {options(dst)}
              </select>
            </label>
          )}
          <p>
            {dst.name} v{targetN} → {src.name} v{n}{tr(" · 변경 노드 ")}{changes.length}{tr("개")}</p>
          <ChangeList changes={changes} />
          {src !== dst && (
            <>
              <small>{tr("저장된 플로우, 패키지 프로필과 상태 검사 경로를 배포합니다. 대상 환경변수는 유지합니다. 별도 인증 정보, 컨텍스트와 미저장 편집 내용은 제외됩니다.")}</small>
              <div className="row">
                <button
                  className="ts-button"
                  disabled={
                    busy ||
                    dst.deployLocked ||
                    (!!baseline &&
                      targetN !== (dst.current || dst.versions.length))
                  }
                  onClick={async () => {
                    if (
                      await ask(
                        tr("플로우 복제"),
                        src.name +
                          " v" +
                          n +
                          " → " +
                          dst.name +
                          tr(" · 대상에 새 버전을 배포합니다. 두 장치가 동시에 외부 설비를 제어할 수 있습니다."),
                        tr("복제 배포"),
                      )
                    )
                      run("command", {
                        id: to,
                        action: "deploy",
                        cloneFrom: from,
                        version: n,
                        expected,
                      });
                  }}
                >{tr("복제 배포")}</button>
                {copy?.id === from && copy.version === n && (
                  <button
                    disabled={busy || !ready}
                    onClick={async () => {
                      if (
                        await ask(
                          tr("이전 완료"),
                          dst.name +
                            tr("에서 설비 동작을 확인했나요? ") +
                            src.name +
                            tr("의 실행을 중지합니다."),
                          tr("원본 중지"),
                          true,
                        )
                      )
                        run("command", {
                          id: from,
                          cutoverTo: to,
                          action: "stop",
                          expected,
                        });
                    }}
                  >{tr("이전 완료 · 원본 중지")}</button>
                )}
                {copy?.id === from && copy.before > 0 && (
                  <button
                    disabled={busy}
                    onClick={async () => {
                      if (
                        await ask(
                          tr("대상 복원"),
                          dst.name +
                            tr("에 복제 전 v") +
                            copy.before +
                            tr("을 다시 배포합니다. 원본은 자동 시작되지 않습니다."),
                          tr("복원"),
                        )
                      )
                        run("restore", {
                          id: to,
                          version: copy.before,
                          expected: dst.generation,
                        });
                    }}
                  >{tr("복제 전 v")}{copy.before}{tr(" 복원")}</button>
                )}
              </div>
              {baseline && targetN !== (dst.current || dst.versions.length) && (
                <small>{tr("복제하려면 대상 기준을 현재 버전으로 선택하세요.")}</small>
              )}
            </>
          )}
        </>
      )}
    </details>
  );
}
