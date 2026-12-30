import { tr } from "./i18n.mjs";
import { Repository, VersionActions } from "./repository.jsx";
import { matchesGroup, targetList } from "./device-groups.mjs";
import React, { useEffect, useState, useRef } from "react";
import { useAsk } from "./dialogs";
const labels = {
  start: "시작",
  stop: "중지",
  restart: "재시작",
  rollback: "이전 버전 복원",
  remove: "제거",
};
const states = {
  pending: "처리 대기",
  running: "실행 중",
  recovering: "시작 확인 중",
  failed: "배포 실패",
  stopped: "중지됨",
};
export function Software({
  rules = [],
  initialDevice,
  scope,
  api,
  devices,
  run,
  busy,
  memberId,
}) {
  const [{ packages, plans, agents, policy }, set] = useState({
    packages: [],
    plans: [],
    agents: [],
  });
  const [query, search] = useState(""),
    [view, filter] = useState("active");
  const shown = packages.filter(
    (p) =>
      [p.app, p.version, p.runtime, p.platform || "linux", p.arch]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()) &&
      (view === "archived"
        ? p.archived
        : !p.archived &&
          (view === "active" ||
            (view === "pending" && !p.approved) ||
            (view === "pinned" && p.pinned) ||
            (view === "candidate" && p.candidate))),
  );
  const [error, fail] = useState(""),
    [file, pick] = useState(),
    [target, select] = useState(initialDevice ? "d:" + initialDevice : ""),
    [tick, refresh] = useState(0);
  const [payload, choose] = useState(),
    [progress, show] = useState(""),
    [uploadError, report] = useState("");
  const current = useRef(null);
  useEffect(() => {
    show("");
    report("");
    return () => {
      current.current = null;
    };
  }, [scope]);
  async function upload() {
    const task = {};
    current.current = task;
    report("");
    show(tr("패키지 확인 중"));
    try {
      if (file.size > 12582912) throw Error(tr("12 MiB 이하의 JSON을 선택하세요."));
      const bundle = JSON.parse(await file.text());
      if (bundle?.manifest?.format === "flow-release-v2") {
        if (payload?.size !== bundle.manifest.size)
          throw Error(tr("서명 정보와 일치하는 .flowbin 파일을 선택하세요."));
        const sendPart = (action, extra) =>
          api("software", { team: scope, bundle, action, ...extra });
        const { missing } = await sendPart("resume");
        const total = bundle.manifest.chunks.length;
        let count = total - missing.length;
        for (const index of missing) {
          if (current.current !== task) return;
          show(tr("전송 ") + count + "/" + total);
          const data = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result.split(",")[1]);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(
              payload.slice(index * 4194304, (index + 1) * 4194304),
            );
          });
          if (current.current !== task) return;
          await sendPart("part", { index, data });
          count++;
        }
      }
      if (current.current === task) await send("upload", { bundle });
    } catch (e) {
      if (current.current === task) report(e.message);
    } finally {
      if (current.current === task) {
        current.current = null;
        show("");
      }
    }
  }
  const ask = useAsk();
  useEffect(() => {
    let active = true,
      timer;
    async function load() {
      try {
        const data = await api("software", { team: scope, action: "list" });
        if (active) {
          set(data);
          fail("");
        }
      } catch (e) {
        if (active) fail(e.message);
      }
      if (active) timer = setTimeout(load, 4000);
    }
    load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [tick, scope]);
  const send = (action, body) =>
    run("software", { action, team: scope, ...body }, () =>
      refresh((t) => t + 1),
    );
  const agent = (id) => agents.find((x) => x.id === id);
  const pkg = (id) => packages.find((p) => p.id === id);
  const dynamic = target.startsWith("r:"),
    group = dynamic || target.startsWith("g:");
  const value = target.slice(2);
  const targets = devices.filter(
    (d) =>
      !d.disabled &&
      !d.pendingApproval &&
      (dynamic
        ? matchesGroup(
            d,
            rules.find((x) => x.id === value),
          )
        : group
          ? d.group === value
          : d.id === value),
  );
  return (
    <section className="ops">
      <article>
        <h2>{tr("소프트웨어 관리")}</h2>
        <p>{tr("Docker · 네이티브 · 연결된 Agent ")}{agents.filter((a) => a.at).length} /{" "}
          {devices.length}{tr(" · 실행 중")}{" "}
          {
            plans.filter((p) => p.status === "running" && agent(p.device)?.at)
              .length
          }
        </p>
        <div className="row">
          <input
            aria-label={tr("서명된 패키지")}
            type="file"
            accept=".json"
            disabled={!!progress}
            onChange={(e) => pick(e.target.files[0])}
          />
          <input
            type="file"
            aria-label={tr("분할 전송 파일")}
            accept=".flowbin"
            disabled={!!progress}
            onChange={(e) => choose(e.target.files[0])}
          />
          <button disabled={busy || !file || !!progress} onClick={upload}>{tr("패키지 등록")}</button>
          {progress && (
            <button
              onClick={() => {
                current.current = null;
                show("");
                report("중단됨 · 같은 파일을 등록하면 이어서 전송합니다.");
              }}
            >
              {progress}{tr(" · 중단")}</button>
          )}
        </div>
        <small>{tr("기존 JSON 최대 8 MiB · JSON과 .flowbin 함께 등록 시 최대 4 GiB · 다른 관리자의 승인이 필요합니다.")}</small>
        {uploadError && <p role="alert">{tr(uploadError)}</p>}
        {error && <p role="alert">{tr(error)}</p>}
      </article>
      <Repository {...{ packages, policy, send, busy }} />
      <div className="ops-cols">
        <article className="ops-form">
          <h2>{tr("배포 저장소")}</h2>
          <input
            aria-label={tr("저장소 검색")}
            placeholder={tr("앱, 버전, OS, 아키텍처 검색")}
            type="search"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <select
            aria-label={tr("저장소 분류")}
            value={view}
            onChange={(e) => filter(e.target.value)}
          >
            <option value="active">{tr("활성 버전")}</option>
            <option value="pending">{tr("승인 대기")}</option>
            <option value="pinned">{tr("고정됨")}</option>
            <option value="candidate">{tr("정리 후보")}</option>
            <option value="archived">{tr("보관함")}</option>
          </select>
          <label>{tr("배포 대상")}<select value={target} onChange={(e) => select(e.target.value)}>
              <option value="">{tr("장치 또는 그룹 선택")}</option>
              {rules.map((r) => (
                <option key={r.id} value={"r:" + r.id}>{tr("동적 그룹 · ")}{r.name}
                </option>
              ))}
              {devices.map((d) => (
                <option key={d.id} value={"d:" + d.id}>
                  {d.name} · {agent(d.id)?.arch || tr("연결 대기")}
                </option>
              ))}
              {[...new Set(devices.map((d) => d.group).filter(Boolean))].map(
                (g) => (
                  <option key={g} value={"g:" + g}>{tr("그룹 · ")}{g}
                  </option>
                ),
              )}
            </select>
          </label>
          {group && (
            <small>{tr("첫 장치 실행 확인 후 나머지 장치에 배포합니다.")}</small>
          )}
          {!packages.length && <p>{tr("등록된 버전이 없습니다.")}</p>}
          {!!packages.length && !shown.length && (
            <small>{tr("일치하는 버전이 없습니다.")}</small>
          )}
          {shown.map((p) => (
            <div key={p.id}>
              <b>
                {p.app} v{p.version}
              </b>{" "}
              · {p.runtime === "host" ? tr("네이티브") : "Docker " + p.runtime} /{" "}
              {p.platform || "linux"} / {p.arch} ·{" "}
              {((p.size || JSON.parse(p.payload).size) / 1048576).toFixed(2)}{" "}
              MiB
              <p>{tr("등록 ")}{p.actor} ·{" "}
                {p.approved ? tr("승인 ") + p.approver : tr("승인 대기")}
              </p>
              <details>
                <summary>{tr("SHA-256 확인")}</summary>
                <code>{JSON.parse(p.payload).sha256}</code>
                {p.approval && (
                  <p>{tr("현장 승인 해시 ")}<code>{p.approval}</code>
                  </p>
                )}
              </details>
              <VersionActions {...{ p, send, busy }} />
              {p.archived ? (
                <small>{tr("보관 중")}</small>
              ) : p.approved ? (
                <button
                  disabled={busy || !targets.length}
                  onClick={async () => {
                    if (
                      await ask(
                        tr("소프트웨어 배포"),
                        p.app +
                          " " +
                          p.version +
                          " → " +
                          targets.map((d) => d.name).join(", "),
                        tr("배포"),
                      )
                    )
                      send("deploy", {
                        id: p.id,
                        [dynamic ? "dynamic" : group ? "group" : "device"]:
                          value,
                        targets: targetList(targets),
                      });
                  }}
                >{tr("배포")}</button>
              ) : (
                <button
                  disabled={busy || p.uploader === (memberId || "bootstrap")}
                  onClick={async () => {
                    if (
                      await ask(
                        tr("버전 승인"),
                        p.app +
                          " " +
                          p.version +
                          " · " +
                          JSON.parse(p.payload).sha256,
                        tr("승인"),
                      )
                    )
                      send("approve", { id: p.id });
                  }}
                >{tr("승인")}</button>
              )}
            </div>
          ))}
        </article>
        <article className="ops-form">
          <h2>{tr("장치별 실행 상태")}</h2>
          {!plans.length && <p>{tr("배포한 소프트웨어가 없습니다.")}</p>}
          {plans.map((p) => {
            const a = agent(p.device),
              m = a?.metrics.find((x) => x.id === p.id),
              name = devices.find((d) => d.id === p.device)?.name;
            return (
              <div key={p.id}>
                <b>
                  {name} · {p.app}
                </b>{" "}
                ·{" "}
                {!a?.at
                  ? tr("연결 끊김")
                  : p.waiting
                    ? tr("첫 장치 확인 대기")
                    : tr(states[p.status])}
                <p>{tr("최근 정상 ")}{pkg(p.current)?.version || "—"}{tr(" · 목표")}{" "}
                  {pkg(p.target)?.version}
                </p>
                {a?.transferControl &&
                  p.running &&
                  !p.waiting &&
                  ["pending", "recovering"].includes(p.status) &&
                  pkg(p.target)?.approval && (
                    <div>
                      <b>
                        {p.paused
                          ? tr("전송 일시정지")
                          : m?.transfer
                            ? tr("장치로 전송 중")
                            : tr("설치 준비 중")}
                      </b>
                      {m?.transfer?.total > 0 && (
                        <>
                          <progress
                            style={{ width: "100%" }}
                            max={m.transfer.total}
                            value={m.transfer.bytes}
                          />
                          <small>
                            {(
                              (100 * m.transfer.bytes) /
                              m.transfer.total
                            ).toFixed(1)}
                            % · {(m.transfer.bytes / 1048576).toFixed(1)} /{" "}
                            {(m.transfer.total / 1048576).toFixed(1)} MiB
                            {!p.paused &&
                              m.transfer.rate > 0 &&
                              " · " +
                                (m.transfer.rate / 1048576).toFixed(2) +
                                tr(" MiB/s · 약 ") +
                                Math.ceil(
                                  (m.transfer.total - m.transfer.bytes) /
                                    m.transfer.rate,
                                ) +
                                tr("초 남음")}{" "}{tr("· 재시도 ")}{m.transfer.tries}{tr("회")}</small>
                        </>
                      )}
                      <div className="row">
                        {(p.paused || m?.transfer) && (
                          <button
                            disabled={busy}
                            onClick={() =>
                              send(
                                p.paused ? "resume-transfer" : "pause-transfer",
                                { id: p.id, revision: p.revision },
                              )
                            }
                          >
                            {p.paused ? tr("전송 재개") : tr("전송 일시정지")}
                          </button>
                        )}
                        <button
                          disabled={busy}
                          onClick={async () => {
                            if (
                              await ask(
                                tr("배포 취소"),
                                p.current
                                  ? tr("최근 정상 버전으로 복원합니다.")
                                  : tr("설치를 중단합니다."),
                                tr("배포 취소"),
                              )
                            )
                              send("cancel-transfer", {
                                id: p.id,
                                revision: p.revision,
                              });
                          }}
                        >{tr("배포 취소")}</button>
                      </div>
                    </div>
                  )}
                {m && (
                  <>
                    <small>
                      CPU {m.cpu || "—"}{tr(" · 메모리 ")}{m.memory || "—"}{tr(" · 재시도")}{" "}
                      {m.retries || 0}
                    </small>
                    <details>
                      <summary>{tr("최근 로그")}</summary>
                      <pre
                        style={{
                          whiteSpace: "pre-wrap",
                          maxHeight: 220,
                          overflow: "auto",
                        }}
                      >
                        {m.logs || tr("로그 없음")}
                      </pre>
                    </details>
                  </>
                )}
                <div className="row">
                  {Object.entries(labels)
                    .filter(([k]) => k !== "rollback" || p.previous)
                    .map(([action, title]) => (
                      <button
                        key={action}
                        disabled={busy || (p.waiting && action !== "remove")}
                        onClick={async () => {
                          if (await ask(title, name + " · " + p.app, title))
                            send(action, { id: p.id });
                        }}
                      >
                        {tr(title)}
                      </button>
                    ))}
                </div>
              </div>
            );
          })}
        </article>
      </div>
    </section>
  );
}
