import { tr } from "./i18n.mjs";
import React, { useState } from "react";
import { useAsk } from "./dialogs";
import { HardDrive, Archive, ShieldCheck } from "lucide-react";
const size = (n) =>
  n < 1024
    ? n + " B"
    : n < 1048576
      ? (n / 1024).toFixed(1) + " KiB"
      : (n / 1048576).toFixed(1) + " MiB";
export function Vault({ data, devices, scope, run, busy, fmt }) {
  const ask = useAsk();
  const [selected, set] = useState("");
  const list = devices.filter((x) => !x.pendingApproval);
  const d =
    list.find((x) => x.id === selected) ||
    list.find((x) => x.archiveCapable && !x.disabled) ||
    list[0];
  if (!d)
    return (
      <article>
        <h2>{tr("암호화 백업")}</h2>
        <p>{tr("승인한 장치가 있으면 여기에서 백업을 관리할 수 있습니다.")}</p>
      </article>
    );
  const rows = data.catalog.filter(
    (x) =>
      x.team === scope &&
      x.kind === "archive" &&
      (x.sourceId === d.id ||
        devices.some(
          (old) => old.id === x.sourceId && old.replacedBy === d.id,
        )),
  );
  const targets = list.filter(
    (x) =>
      x.id !== d.id &&
      x.team === d.team &&
      x.app === d.app &&
      !x.running &&
      x.online &&
      x.status === "중지됨" &&
      !x.versions.length &&
      !x.disabled &&
      x.archiveCapable &&
      !x.deployLocked &&
      !x.transfer,
  );
  const working = busy || !!d.transfer;
  const supported =
    data.backupEnabled && d.online && d.archiveCapable && !d.disabled;
  const policy = d.backupPolicy;
  const send = (action, extra = {}) =>
    run("vault", {
      team: scope,
      id: d.id,
      expected: d.generation,
      action,
      ...extra,
    });
  return (
    <>
      <div className="ops">
        <article className="ops-form">
          <h2>
            <HardDrive size={18} />{tr(" 런타임 데이터")}</h2>
          <label>{tr("백업 대상")}<select
              aria-label={tr("백업 대상")}
              value={d.id}
              onChange={(e) => set(e.target.value)}
            >
              {list.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.app} / {x.group} / {x.name}
                </option>
              ))}
            </select>
          </label>
          <div className="row">
            <span className={"outcome " + (supported ? "success" : "pending")}>
              {d.disabled ? tr("사용 중지") : d.online ? tr(d.status) : tr("오프라인")}
            </span>
            <small>
              {d.agent ? "Agent " + d.agent : tr("버전 미확인")} ·{" "}
              {d.hosted ? tr("호스팅") : d.identity ? "mTLS" : tr("토큰 인증")}
            </small>
          </div>
          <small>{tr("플로우와 환경변수, Node-RED 자격 증명, 디스크에 저장된 Context, 라이브러리 및 사용자 파일을 포함합니다. 파일 합계는 최대 24 MiB입니다.")}</small>
          {!supported && (
            <p>
              {!data.backupEnabled
                ? tr("서버의 백업 키를 먼저 설정하세요.")
                : d.runtimeDriver === "docker"
                  ? tr("Docker 데이터는 복구 및 백업 탭에서 볼륨을 포함해 백업하세요.")
                  : tr("프로세스 모드의 온라인 Agent 0.12 이상이 필요합니다. 원격 장치는 인증서로 등록하세요.")}
            </p>
          )}
          {d.transfer ? (
            <p role="status">
              {d.transfer.mode === "capture" ? tr("백업 전송 중") : tr("복원 전송 중")}
            </p>
          ) : (
            d.lastTransfer && (
              <div
                className={d.lastTransfer.success ? "" : "form-error"}
                role="status"
              >
                {d.lastTransfer.message}
                <small>{fmt(d.lastTransfer.time)}</small>
              </div>
            )
          )}
          <button
            className="ts-button"
            disabled={working || !supported || !d.current}
            onClick={async () => {
              if (
                !d.running ||
                (await ask(
                  tr("실행 중 백업"),
                  tr("아직 디스크에 기록되지 않은 Context와 변경 중인 파일은 빠질 수 있습니다. 일관된 백업이 필요하면 먼저 런타임을 중지하세요."),
                  tr("백업 시작"),
                ))
              )
                send("capture");
            }}
          >{tr("지금 백업")}</button>
        </article>
        <article>
          <h2>{tr("정기 백업")}</h2>
          <form
            key={d.id + ":" + policy?.hours + ":" + policy?.keep}
            className="ops-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget),
                hours = +f.get("hours"),
                keep = +f.get("keep");
              if (
                !hours ||
                (await ask(
                  tr("정기 백업 설정"),
                  tr("저장 직후 첫 백업을 시도합니다. 수동 백업을 포함하여 이 장치의 최신 ") +
                    keep +
                    tr("개만 남기고 초과분을 삭제합니다."),
                  tr("설정 저장"),
                  true,
                ))
              )
                send("schedule", { hours, keep });
            }}
          >
            <div className="two">
              <label>{tr("실행 주기")}<select name="hours" defaultValue={policy?.hours || 0}>
                  {[0, 1, 6, 12, 24, 168].map((h) => (
                    <option key={h} value={h}>
                      {h === 0
                        ? tr("사용 안 함")
                        : h === 168
                          ? tr("매주")
                          : h + tr("시간마다")}
                    </option>
                  ))}
                </select>
              </label>
              <label>{tr("보관 개수")}<input
                  name="keep"
                  type="number"
                  min="1"
                  max="90"
                  required
                  defaultValue={policy?.keep || 7}
                />
              </label>
            </div>
            {policy && <small>{tr("다음 시도 · ")}{fmt(policy.next)}</small>}
            <button disabled={working || (!supported && !policy)}>{tr("백업 정책 저장")}</button>
          </form>
        </article>
      </div>
      <article className="vault-list">
        <div className="row">
          <h2>
            <Archive size={18} />{tr(" 보관된 백업 · ")}{rows.length}{tr("개")}</h2>
          <span className="outcome success">
            <ShieldCheck size={14} /> AES-256-GCM
          </span>
        </div>
        <p>{tr("복원하면 기존 파일을 별도 폴더에 보관하고 선택한 버전으로 재배포합니다. 먼저 장치 상세에서 런타임을 중지하세요.")}</p>
        {!rows.length && <p>{tr("아직 완료된 백업이 없습니다.")}</p>}
        {rows.map((b) => (
          <div className="line" key={b.id}>
            <div className="row">
              <strong>
                {b.name} · v{b.version}
              </strong>
              <small>{fmt(b.created)}</small>
            </div>
            <p>
              {b.count}{tr("개 파일 · 원본 ")}{size(b.bytes)}{tr(" · 저장 ")}{size(b.stored)} ·{" "}
              {b.actor}
            </p>
            {b.sourceId === d.id && (
              <details>
                <summary>{tr("신규 장치로 복원")}</summary>
                <p>{tr("장치 상세에서 원본과 신규 장치를 모두 중지하세요. 같은 프로젝트에서 배포 이력이 없는 장치만 선택할 수 있습니다. 대상의 인증서와 네트워크 설정은 유지합니다.")}</p>
                {!targets.length && (
                  <small>{tr("온라인 상태로 중지된 신규 장치가 없습니다.")}</small>
                )}
                {targets.map((x) => (
                  <button
                    key={x.id}
                    disabled={working || d.running || !d.online || d.disabled || d.status!=="중지됨"}
                    onClick={async () => {
                      if (
                        await ask(
                          tr("신규 장치 복원 및 시작"),
                          d.name +
                            tr("의 플로우, 환경변수, 자격 증명과 파일로 ") +
                            x.name +
                            tr("의 데이터를 교체합니다. 원본 설비가 정지해 있는지 확인하세요."),
                          tr("복원 및 시작"),
                          true,
                          [
                            ["백업", fmt(b.created)],
                            ["대상", x.name + " · " + x.group],
                          ],
                        )
                      )
                        send("restore-new", {
                          id: x.id,
                          expected: x.generation,
                          sourceId: d.id,
                          sourceGeneration: d.generation,
                          archive: b.id,
                        });
                    }}
                  >
                    {x.name} · {x.group}{tr("에 복원")}</button>
                ))}
              </details>
            )}
            {b.verified && <small>{tr("무결성 검증 완료 · ")}{fmt(b.verified)}</small>}
            <div className="row">
              <button
                disabled={working}
                onClick={() => send("verify", { archive: b.id })}
              >{tr("무결성 검증")}</button>
              <button
                disabled={
                  working || !supported || d.running || d.status !== "중지됨"
                }
                onClick={async () => {
                  if (
                    await ask(
                      tr("데이터 복원"),
                      fmt(b.created) +
                        tr(" 백업의 파일과 환경변수로 ") +
                        d.name +
                        tr("의 데이터를 교체하고 런타임을 시작합니다."),
                      tr("복원 및 시작"),
                      true,
                    )
                  )
                    send("restore", { archive: b.id });
                }}
              >{tr("복원 및 시작")}</button>
              <button
                disabled={working}
                onClick={async () => {
                  if (
                    await ask(
                      tr("백업 영구 삭제"),
                      b.name + " · " + fmt(b.created) + tr(" 백업을 삭제합니다."),
                      tr("삭제"),
                      true,
                    )
                  )
                    send("delete", { archive: b.id });
                }}
              >{tr("삭제")}</button>
            </div>
          </div>
        ))}
      </article>
    </>
  );
}
