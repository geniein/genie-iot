import { tr } from "./i18n.mjs";
import React, { useEffect, useState } from "react";
import { useAsk } from "./dialogs";
import { Empty } from "./console-ui";
export function RuntimeReleases({ initial,api, run, busy, devices, fmt }) {
  const ask = useAsk();
  const [catalog, list] = useState([]),
    [versions, setVersions] = useState([]),
    [choice, select] = useState(""),
    [id, pick] = useState(initial||""),
    [target, setTarget] = useState(""),
    [stage, setStage] = useState(""),
    [error, fail] = useState("");
  const d =
    devices.find((x) => x.id === id) ||
    devices.find((x) => x.releaseCapable) ||
    devices[0];
  const release = catalog.find((x) => x.version === target);
  const job = d?.runtimeChange;
  const reason = !d
    ? ""
    : job?.pending
      ? "버전 전환 중입니다. 완료 후 자동으로 갱신됩니다."
      : d.runtimeDriver === "docker"
        ? "Docker 장치는 런타임 및 네트워크에서 이미지 스택을 선택하세요."
        : !d.online
          ? "Agent 연결을 확인하세요."
          : !d.releaseCapable || (!d.hosted && !d.identity)
            ? "M27 Agent와 로컬 호스팅 또는 장치 인증서가 필요합니다."
            : d.editing
              ? "개발 모드를 종료하세요."
              : d.deployLocked
                ? "배포 잠금을 해제하세요."
                : d.status !== "실행 중" || d.applied !== d.generation
                  ? "기존 런타임이 정상 실행된 후 변경할 수 있습니다."
                  : "";
  useEffect(() => {
    api("runtimes", { action: "list" })
      .then(list)
      .catch((e) => fail(e.message));
  }, [api]);
  async function prepare(action) {
    fail("");
    setStage(action);
    try {
      const result = await api("runtimes", { action, version: choice });
      if (action === "official") {
        setVersions(result);
        select(result[0]?.version || "");
      } else {
        list(await api("runtimes", { action: "list" }));
        setTarget(result.version);
      }
    } catch (e) {
      fail(e.message);
    } finally {
      setStage("");
    }
  }
  async function change(rollback) {
    const version = rollback ? d.runtimePrevious.version : target;
    const action = rollback ? "rollback" : "switch";
    if (
      await ask(
        rollback ? tr("Node-RED 롤백") : tr("Node-RED 버전 전환"),
        tr("설치 파일 검증 후 런타임을 중지하고 장치 데이터를 백업합니다. 전환 중 HTTP와 설비 통신이 일시 중단됩니다. 플로우 배포 이력은 유지됩니다."),
        rollback ? tr("롤백 실행") : tr("전환 실행"),
        true,
        [
          ["장치", d.name],
          ["현재", d.redVersion],
          ["목표", version],
        ],
      )
    )
      run("runtimes", { action, id: d.id, version, expected: d.generation });
  }
  return (
    <>
      <article>
        <h2>{tr("공식 런타임 준비")}</h2>
        <p>{tr("중앙 서버가 npm에서 공식 패키지를 내려받아 의존성을 검증합니다. 현장 PC는 npm에 연결하지 않아도 됩니다.")}</p>
        <div className="ops-form">
          <button onClick={() => prepare("official")} disabled={!!stage}>
            {stage === "official" ? tr("조회 중…") : tr("공식 버전 조회")}
          </button>
          {!!versions.length && (
            <>
              <label>{tr("공식 Node-RED 버전")}<select
                  value={choice}
                  onChange={(e) => select(e.target.value)}
                  disabled={!!stage}
                >
                  {versions.map((x) => (
                    <option key={x.version} value={x.version}>
                      {x.version} · Node.js {x.engine}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="ts-button"
                disabled={
                  !!stage ||
                  !choice ||
                  catalog.some((x) => x.version === choice)
                }
                onClick={() => prepare("prepare")}
              >
                {stage === "prepare"
                  ? tr("의존성 확인 및 패키지 준비 중…")
                  : tr("서버에 준비")}
              </button>
            </>
          )}
          {error && <p role="alert">{tr(error)}</p>}
        </div>
        <h3>{tr("준비된 버전 · ")}{catalog.length}</h3>
        {catalog.map((x) => (
          <div key={x.version} className="line">
            <b>Node-RED {x.version}</b>
            <p>
              Node.js {x.engine} · {(x.size / 1048576).toFixed(1)} MB
            </p>
            <details>
              <summary>{tr("SHA-256 확인")}</summary>
              <code style={{ overflowWrap: "anywhere" }}>{x.sha256}</code>
            </details>
          </div>
        ))}
      </article>
      <article>
        <h2>{tr("장치별 버전 관리")}</h2>
        {!d ? (
          <Empty title={tr("등록된 장치가 없습니다")} />
        ) : (
          <>
            <div className="ops-form">
              <label>{tr("대상 장치")}<select
                  value={d.id}
                  onChange={(e) => {
                    pick(e.target.value);
                    setTarget("");
                  }}
                >
                  {devices.map((x) => (
                    <option value={x.id} key={x.id}>
                      {x.name} · {x.app}
                    </option>
                  ))}
                </select>
              </label>
              <div className="facts">
                <div>{tr("현재 Node-RED")}<b>{d.redVersion || tr("미확인")}</b>
                </div>
                <div>
                  Agent<b>{d.agent || tr("미확인")}</b>
                </div>
              </div>
              <label>{tr("설치할 Node-RED 버전")}<select
                  disabled={!!reason}
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                >
                  <option value="">{tr("준비된 버전 선택")}</option>
                  {catalog.map((x) => (
                    <option key={x.version} value={x.version}>
                      {x.version}
                    </option>
                  ))}
                </select>
              </label>
              {reason && <p role="status">{tr(reason)}</p>}
              <div className="row">
                <button
                  disabled={
                    busy || !!reason || !release || target === d.redVersion
                  }
                  className="ts-button"
                  onClick={() => change(false)}
                >{tr("버전 전환")}</button>
                {d.runtimePrevious && (
                  <button
                    disabled={busy || !!reason}
                    onClick={() => change(true)}
                  >{tr("이전 버전으로 롤백")}</button>
                )}
              </div>
              {d.runtimePrevious && (
                <small>{tr("롤백 대상 · Node-RED ")}{d.runtimePrevious.version}</small>
              )}
            </div>
            <h3>{tr("전환 이력")}</h3>
            {job?.pending && (
              <p>
                {job.from} → {job.to}{tr(" · 준비 및 기동 확인 중")}</p>
            )}
            {!job && <p>{tr("아직 버전 전환 기록이 없습니다.")}</p>}
            {(d.runtimeHistory || []).map((x) => (
              <div className="line" key={x.id}>
                <b>
                  {x.from} → {x.to} ·{" "}
                  {
                    tr({
                      success: "적용 완료",
                      retained: "이전 버전 실행 중",
                      failed: "실패",
                    }[x.outcome])
                  }
                </b>
                <p>
                  {fmt(x.time)} · {x.actor} ·{" "}
                  {x.action === "rollback" ? tr("롤백") : tr("전환")}
                </p>
                {x.error && <p role="alert">{tr(x.error)}</p>}
              </div>
            ))}
          </>
        )}
      </article>
    </>
  );
}
