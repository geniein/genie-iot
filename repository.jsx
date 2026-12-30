import { tr, locale } from "./i18n.mjs";
import React from "react";
import { useAsk } from "./dialogs";
const mb = (n) =>
  (n / 1048576).toLocaleString(locale(), { maximumFractionDigits: 2 }) + " MiB";
const title = (p) =>
  p.app + " v" + p.version + " · " + (p.platform || "linux") + "/" + p.arch;
export function Repository({ packages, policy, send, busy }) {
  const ask = useAsk();
  if (!policy) return null;
  const old = packages.filter((p) => p.candidate);
  return (
    <article className="ops-form repo-panel">
      <div className="row">
        <h2>{tr("저장소 용량 및 보관 정책")}</h2>
        <b>
          {mb(policy.used)} /{" "}
          {policy.quota ? policy.quota + " MiB" : tr("제한 없음")}
        </b>
      </div>
      {policy.quota > 0 && (
        <progress
          aria-label={tr("팀 저장소 사용량")}
          max={policy.quota * 1048576}
          value={policy.used}
        />
      )}
      <small>{tr("등록 ")}{packages.length}{tr("개 · 보관함 ")}{mb(policy.archivedBytes)}{tr(" · 정리 후보")}{" "}
        {old.length}{tr("개")}</small>
      <form
        key={policy.revision}
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          send("policy", {
            keep: Number(data.get("keep")),
            quota: Number(data.get("quota")),
            revision: policy.revision,
          });
        }}
      >
        <label>{tr("팀 용량 한도(MiB) · 0은 무제한")}<input
            name="quota"
            type="number"
            required
            min="0"
            max="1048576"
            defaultValue={policy.quota}
          />
        </label>
        <label>{tr("최근 등록 버전 유지 수")}<input
            name="keep"
            type="number"
            required
            min="1"
            max="100"
            defaultValue={policy.keep}
          />
        </label>
        <button disabled={busy}>{tr("정책 저장")}</button>
      </form>
      <small>{tr("앱·OS·아키텍처·실행 방식별로 최근 등록 버전을 유지합니다. 고정 및 배포·복원에 필요한 버전은 정리 대상에서 제외합니다. 보관함도 용량에 포함됩니다.")}</small>
      {old.length > 0 && (
        <details>
          <summary>{tr("정리 후보 확인 · ")}{mb(old.reduce((n, p) => n + p.size, 0))}
          </summary>
          <div className="center-list">
            {old.map((p) => (
              <p key={p.id}>
                {title(p)} · {mb(p.size)}
              </p>
            ))}
          </div>
          <button
            disabled={busy}
            onClick={async () => {
              if (
                await ask(
                  tr("이전 버전 보관"),
                  old.length + tr("개를 보관함으로 이동합니다. 파일은 유지됩니다."),
                  tr("보관"),
                )
              )
                send("archive-old", { ids: old.map((x) => x.id) });
            }}
          >{tr("후보 일괄 보관")}</button>
        </details>
      )}
    </article>
  );
}
export function VersionActions({ p, send, busy }) {
  const ask = useAsk();
  return (
    <div className="row">
      {p.inUse && <small>{tr("배포·복원 보호")}</small>}
      {p.archived ? (
        <>
          <button
            disabled={busy}
            onClick={() =>
              send("restore-package", { id: p.id, archived: p.archived })
            }
          >{tr("보관함에서 복원")}</button>
          <button
            disabled={busy || p.inUse || p.pinned}
            onClick={async () => {
              if (
                await ask(
                  tr("패키지 영구 삭제"),
                  title(p) +
                    tr("의 등록 정보와 서버 파일을 삭제합니다. 되돌릴 수 없습니다."),
                  tr("영구 삭제"),
                  true,
                )
              )
                send("purge", { id: p.id, archived: p.archived });
            }}
          >{tr("영구 삭제")}</button>
        </>
      ) : (
        <>
          <button
            disabled={busy}
            onClick={() => send(p.pinned ? "unpin" : "pin", { id: p.id })}
          >
            {p.pinned ? tr("고정 해제") : tr("버전 고정")}
          </button>
          <button
            disabled={busy || p.inUse || p.pinned}
            onClick={async () => {
              if (
                await ask(
                  tr("패키지 보관"),
                  title(p) +
                    tr("을 보관함에 옮기면 복원 전에는 배포할 수 없습니다."),
                  tr("보관"),
                )
              )
                send("archive", { id: p.id });
            }}
          >{tr("보관함으로")}</button>
        </>
      )}
    </div>
  );
}
