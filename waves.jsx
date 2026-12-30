import { tr, locale } from "./i18n.mjs";
import React, { useState } from "react";
import { useAsk } from "./dialogs";
const states = {
  running: "배포 중",
  stopping: "중단 대기",
  stopped: "중단됨",
  blocked: "자동 중단",
  done: "완료",
  partial: "일부 실패",
  restoring: "롤백 중",
  restored: "롤백 완료",
  restoreFailed: "롤백 실패",
};
const outcomes = {
  success: "성공",
  rollback: "실패 · 자동 복원",
  failed: "실패",
  timeout: "시간 초과",
  superseded: "다른 명령으로 대체",
};
export function Waves({ data, d, app, run, busy, snaps, groups }) {
  const ask = useAsk();
  const [group, setGroup] = useState(d.group);
  const targets = app.filter((x) => x.group === group && x.team === d.team);
  const waves = (data.waves || []).filter(
    (w) => w.team === d.team && w.app === d.app,
  );
  async function act(w, rollback) {
    const label = rollback ? "일괄 롤백" : "추가 배포 중단";
    if (
      await ask(
        label,
        rollback
          ? tr("배포 명령을 받은 장치마다 직전 플로우와 패키지 프로필을 다시 배포합니다. 현재 환경변수는 유지합니다.")
          : tr("이미 보낸 명령은 완료될 때까지 기다립니다. 다음 장치부터 배포하지 않습니다."),
        label,
        true,
      )
    )
      run("wave", {
        id: w.id,
        team: w.team,
        status: w.status,
        action: rollback ? "rollback" : "stop",
      });
  }
  return (
    <section className="wave-panel">
      <article>
        <h2>{tr("그룹 순차 배포")}</h2>
        {!waves.length && (
          <p>{tr("첫 장치의 상태 확인 후 다음 묶음으로 진행합니다. 배포를 시작하면 이곳에서 장치별 결과를 볼 수 있습니다.")}</p>
        )}
        {waves.map((w) => {
          const done = w.targets.filter((t) => t.result),
            bad = done.filter((t) => t.result !== "success").length;
          const rolling = w.status.startsWith("restor");
          const message =
            rolling && w.status === "restoring"
              ? "이전 버전 적용 중"
              : w.waitSince
                ? "다음 장치 연결 대기"
                : w.message;
          return (
            <div className="line" key={w.id}>
              <strong>
                {w.group} · {w.name}　{tr(states[w.status])}
              </strong>
              <small>
                {new Date(w.created).toLocaleString(locale())} · {w.size}{tr("대씩 · 중단 기준 ")}{w.threshold}%
              </small>
              <progress
                aria-label={tr("처리한 장치")}
                max={w.targets.length}
                value={done.length}
              />
              <div>{tr("처리 ")}{done.length} / {w.targets.length}{tr("대　실패 ")}{bad}{tr("대 (")}{done.length ? +((100 * bad) / done.length).toFixed(1) : 0}%)
              </div>
              {message && (
                <p
                  className={
                    ["blocked", "partial", "restoreFailed"].includes(w.status)
                      ? "form-error"
                      : ""
                  }
                >
                  {tr(message)}
                </p>
              )}
              <details>
                <summary>{tr("장치별 결과")}</summary>
                {w.targets.map((t) => (
                  <p key={t.id}>
                    {t.name} · v{t.before}
                    {t.version
                      ? " → v" +
                        t.version +
                        " · " +
                        (outcomes[t.result] || tr("확인 중"))
                      : tr(" · 미배포")}
                    {t.restore &&
                      tr(" / 롤백 v") +
                        t.restore +
                        " · " +
                        (outcomes[t.restoreResult] || tr("확인 중"))}
                  </p>
                ))}
              </details>
              {w.status === "running" && (
                <button disabled={busy} onClick={() => act(w, false)}>{tr("추가 배포 중단")}</button>
              )}
              {["blocked", "partial", "done", "stopped"].includes(w.status) && (
                <button disabled={busy} onClick={() => act(w, true)}>{tr("일괄 롤백")}</button>
              )}
            </div>
          );
        })}
      </article>
      <aside>
        <h2>{tr("순차 배포 설정")}</h2>
        {!snaps.length ? (
          <p>{tr("먼저 라이브러리에 스냅샷을 저장하세요.")}</p>
        ) : (
          <form
            className="ops-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const f = Object.fromEntries(new FormData(e.currentTarget));
              const snap = snaps.find((s) => s.id === f.snapshot);
              if (
                await ask(
                  tr("순차 배포 시작"),
                  group +
                    tr(" 그룹 ") +
                    targets.length +
                    tr("대에 ") +
                    snap.name +
                    tr("을 적용합니다. 첫 장치는 ") +
                    targets[0].name +
                    tr("입니다. 누적 실패율이 ") +
                    f.threshold +
                    tr("% 이상이면 다음 배포를 중단합니다."),
                  tr("배포 시작"),
                )
              )
                run("wave", {
                  team: d.team,
                  app: d.app,
                  group,
                  action: "create",
                  snapshot: f.snapshot,
                  size: +f.size,
                  threshold: +f.threshold,
                  expected: Object.fromEntries(
                    targets.map((t) => [t.id, t.generation]),
                  ),
                });
            }}
          >
            <label>{tr("대상 그룹")}<select value={group} onChange={(e) => setGroup(e.target.value)}>
                {groups.map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
            </label>
            <label>{tr("배포 스냅샷")}<select name="snapshot">
                {snaps.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {s.source}
                  </option>
                ))}
              </select>
            </label>
            <label>{tr("첫 장치 이후 동시 배포 대수")}<input
                type="number"
                required
                min="1"
                max="100"
                name="size"
                defaultValue="1"
              />
            </label>
            <label>{tr("누적 실패율 중단 기준 (%)")}<input
                type="number"
                required
                min="1"
                max="100"
                name="threshold"
                defaultValue="20"
              />
            </label>
            <small>{tr("대상 ")}{targets.length}{tr("대 모두 이전 버전이 정상 실행 중이어야 합니다. 장치별 환경변수는 유지합니다.")}</small>
            <button className="ts-button" disabled={busy || !targets.length}>{tr("순차 배포 시작")}</button>
          </form>
        )}
      </aside>
    </section>
  );
}
