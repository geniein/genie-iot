import { tr } from "./i18n.mjs";
import { Empty } from "./console-ui";
import { useAsk } from "./dialogs";
import React, { useState } from "react";
const labels = {
  pending: "응답 대기",
  success: "적용 성공",
  failed: "적용 실패",
  rollback: "자동 복원",
  superseded: "후속 명령으로 대체",
  legacy: "기록 없음",
};
function Outcome({ v }) {
  return (
    <strong className={"outcome " + v.outcome}>
      {tr(labels[v.outcome]) || labels.legacy}
    </strong>
  );
}
export function Restore({ v, d, version, run, busy, P }) {
  const ask = useAsk();
  const [restoreEnv, set] = useState(false);
  return (
    <div className="row restore">
      {v.env && (
        <label>
          <input
            type="checkbox"
            checked={restoreEnv}
            onChange={(e) => set(e.target.checked)}
          />{tr("환경변수 교체 (")}{Object.keys(v.env).length}{tr("개)")}</label>
      )}
      <button
        disabled={busy}
        onClick={async () =>
          (await ask(
            tr("플로우 복원 배포"),
            restoreEnv
              ? tr("새 버전으로 배포하고 기존 환경변수를 모두 교체합니다.")
              : tr("새 버전으로 배포합니다. 대상 장치의 환경변수는 유지됩니다."),
            tr("복원 배포"),
            restoreEnv,
            [
              ["대상 장치", d.name],
              ["복원 원본", version ? "v" + version : v.name],
            ],
          )) &&
          run(
            "restore",
            {
              id: d.id,
              expected: d.generation,
              version,
              snapshot: version ? undefined : v.id,
              restoreEnv,
            },
            () => P("배포 결과"),
          )
        }
      >{tr("복원 배포")}</button>
    </div>
  );
}
export function Deliveries({ devices, admin, canRegister, fmt, ...props }) {
  const [filter, set] = useState("");
  const rows = devices
    .flatMap((d) => d.versions.map((v, i) => ({ d, v, version: i + 1 })))
    .sort((a, b) => b.v.time - a.v.time);
  const groups = Object.groupBy(
    rows,
    (x) => x.v.batch || x.d.id + "-" + x.version,
  );
  const batches = Object.values(groups).filter(
    (batch) =>
      !filter || batch.some((x) => (x.v.outcome || "legacy") === filter),
  );
  return (
    <article className="pane deliveries">
      <div className="row">
        <h2>{tr("배포 결과 · ")}{batches.length}{tr("건")}</h2>
        <select
          value={filter}
          aria-label={tr("배포 상태")}
          onChange={(e) => set(e.target.value)}
        >
          <option value="">{tr("전체 상태")}</option>
          {Object.entries(labels).map(([k, l]) => (
            <option key={k} value={k}>
              {tr(l)}
            </option>
          ))}
        </select>
      </div>
      {!batches.length && (
        <Empty
          title={tr("해당하는 배포 기록이 없습니다")}
          reset={filter ? () => set("") : undefined}
        />
      )}
      {batches.map((batch) => {
        const { d, v, version } = batch[0];
        return (
          <details className="line" key={v.batch || d.id + "-" + version}>
            <summary>
              <b>
                {v.source || (v.job ? tr("예약 배포") : d.app)} ·{" "}
                {batch.length === 1
                  ? d.name + " v" + version
                  : batch.length + tr("대")}
              </b>{" "}
              {Object.entries(labels).map(([k, l]) => {
                const count = batch.filter(
                  (x) => (x.v.outcome || "legacy") === k,
                ).length;
                return count ? (
                  <span key={k} className={"outcome " + k}>
                    {tr(l)} {count}
                  </span>
                ) : null;
              })}
              <small>
                {fmt(v.time)} · {v.actor}
              </small>
            </summary>
            {batch.map(({ d, v, version }) => (
              <div className="release" key={d.id}>
                <b>
                  {d.name} · v{version}
                </b>{" "}
                <Outcome v={v} />
                <p>
                  {v.backupId && tr("배포 전 백업 저장 · ")}
                  {v.profile || tr("기본 구성")} ·{" "}
                  {v.healthPath ? "GET " + v.healthPath : tr("프로세스 확인")}{" "}
                  {v.finished && " · " + fmt(v.finished)}{" "}
                  {v.activeVersion != null &&
                    tr(" · 보고 버전 v") + v.activeVersion}
                </p>
                {v.reason && <p role="alert">{tr(v.reason)}</p>}
                {canRegister && (admin || !d.hosted) && (
                  <Restore {...{ d, v, version, ...props }} />
                )}
              </div>
            ))}
          </details>
        );
      })}
    </article>
  );
}
export function PipelineRun({
  p,
  devices,
  run,
  busy,
  write,
  snaps,
  fmt,
  memberId,
  role,
  now,
}) {
  const ask = useAsk();
  const target = (x) => devices.find((t) => t.id === x.id);
  const release = (x) => target(x)?.versions[x.version - 1];
  const step = p.steps[p.index],
    last = p.steps[p.index - 1];
  const protectedStage = (i) =>
    p.protectedFinal &&
    i === p.steps.length - 1 &&
    (role !== "admin" || (memberId || "bootstrap") === p.creator);
  const waitUntil = (last?.completed || 0) + (p.waitMinutes || 0) * 60000;
  const remaining = last?.completed
    ? Math.max(0, Math.ceil((waitUntil - (now || Date.now())) / 1000))
    : 0;
  const issues = step
    ? step.ids.filter((id) => {
        const d = target({ id });
        return (
          !d ||
          d.disabled ||
          d.pendingApproval ||
          d.deployLocked ||
          d.generation !== step.expected[id] ||
          d.group !== step.group
        );
      })
    : [];
  const ready = p.steps.slice(0, p.index).every(
    (s) =>
      s.completed &&
      s.results.every((x) => {
        const d = target(x),
          v = release(x);
        return (
          d?.online &&
          d.status === "실행 중" &&
          !d.failure &&
          !d.stateError &&
          d.current === x.version &&
          d.applied === x.generation &&
          d.generation === x.generation &&
          (!v?.healthPath || d.healthPassed === v.healthPath)
        );
      }),
  );
  const failures = last?.results?.filter((x) =>
    ["failed", "rollback"].includes(release(x)?.outcome),
  ).length;
  const action = async (route, msg) =>
    (await ask(
      tr("파이프라인 · ") + p.name,
      msg,
      {
        promote: "다음 단계 배포",
        "retry-stage": "재시도",
        "abort-pipeline": "중단하기",
      }[route],
      route === "abort-pipeline",
    )) &&
    run(route, { id: p.id, index: p.index, attempt: last?.attempts?.length });
  return (
    <div className="line">
      <b>
        {p.name} · {snaps.find((s) => s.id === p.snapshot)?.name}
      </b>
      <p>
        {p.actor}{tr(" 생성 · ")}{p.steps.filter((x) => x.completed).length}/
        {p.steps.length}{tr("단계 완료")}{p.waitMinutes > 0 ? tr(" · 단계 간 ") + p.waitMinutes + tr("분 대기") : ""}
        {p.protectedFinal ? tr(" · 운영 별도 승인") : ""}
      </p>
      <progress
        aria-label={tr("단계별 배포 진행률")}
        max={p.steps.length}
        value={p.steps.filter((x) => x.completed).length}
      />
      {!p.completed && !p.cancelled && (
        <div role="status">
          {remaining > 0 && (
            <p>{tr("다음 승인까지 ")}{Math.ceil(remaining / 60)}{tr("분 · ")}{fmt(waitUntil)}{tr("부터 가능")}</p>
          )}
          {step && !ready && (
            <p>{tr("이전 단계 전체의 정상 실행 확인이 필요합니다.")}</p>
          )}
          {!!issues.length && (
            <p>{tr("배포 잠금 또는 구성 변경 ·")}{" "}
              {issues.map((id) => target({ id })?.name || id).join(", ")}
            </p>
          )}
          {(protectedStage(p.index) ||
            (failures > 0 && protectedStage(p.index - 1))) && (
            <p>{tr("생성자 외 관리자의 운영 승인이 필요합니다.")}</p>
          )}
        </div>
      )}
      {p.steps.map((s, i) => (
        <div
          key={s.group}
          className={
            "stage " + (s.completed ? "done" : s === step ? "next" : "")
          }
        >
          <b>
            {i === 0 ? tr("개발") : i === p.steps.length - 1 ? tr("운영") : tr("검증")} ·{" "}
            {s.group} ·{" "}
            {s.completed ? tr("완료") : s.results ? tr("배포 요청됨") : tr("승인 대기")}
          </b>
          {s.ids.map((id) => {
            const x = s.results?.find((r) => r.id === id),
              v = x && release(x);
            return (
              <div key={id}>
                {target({ id })?.name || tr("삭제된 장치")}{" "}
                {v && (
                  <>
                    v{x.version} <Outcome v={v} /> {tr(v.reason)}
                  </>
                )}
              </div>
            );
          })}
          {s.attempts?.map((a, i) => (
            <small key={a.batch}>
              {i + 1}{tr("차 · ")}{a.results.length}{tr("대 · ")}{a.actor} · {fmt(a.time)}
              <br />
            </small>
          ))}
        </div>
      ))}
      {p.completed
        ? tr("전체 완료 · ") + fmt(p.completed)
        : p.cancelled
          ? tr("중단 · ") + fmt(p.cancelled)
          : write && (
              <>
                <div className="row">
                  {step && (
                    <button
                      className="ts-button"
                      disabled={
                        busy ||
                        !ready ||
                        !!remaining ||
                        !!issues.length ||
                        protectedStage(p.index)
                      }
                      onClick={() =>
                        action(
                          "promote",
                          step.group +
                            " 그룹 " +
                            step.ids.length +
                            "대에 배포할까요?",
                        )
                      }
                    >
                      {step.group}{tr(" 배포 승인")}</button>
                  )}
                  {!!failures && (
                    <button
                      disabled={busy || protectedStage(p.index - 1)}
                      onClick={() =>
                        action("retry-stage", "실패 장치만 다시 배포할까요?")
                      }
                    >{tr("실패 ")}{failures}{tr("대 재시도")}</button>
                  )}
                  <button
                    disabled={busy}
                    onClick={() =>
                      action(
                        "abort-pipeline",
                        "파이프라인을 중단할까요? 이미 요청된 배포는 유지됩니다.",
                      )
                    }
                  >{tr("중단")}</button>
                </div>
                {!ready && (
                  <p>{tr("이전 단계의 모든 장치가 승인된 버전으로 실행 중이어야 합니다.")}</p>
                )}
              </>
            )}
    </div>
  );
}
