import { tr } from "./i18n.mjs";
import React, { useState } from "react";
import { HardDrive, RotateCw, Package, Download } from "lucide-react";
import { useAsk } from "./dialogs";
import { Empty } from "./console-ui";

export function AgentInfo({ d, admin, busy, run }) {
  const ask = useAsk();
  const facts = [
    ["호스트", d.hostName],
    ["프로세스 PID", d.runtimePid],
    [
      "프로세스 실행 시간",
      d.processSeconds == null ? null : d.processSeconds + "초",
    ],
    [
      "프로세스 CPU",
      d.processCpu == null ? null : d.processCpu.toFixed(1) + "%",
    ],
    [
      "프로세스 메모리",
      d.processBytes == null
        ? null
        : Math.round(d.processBytes / 1048576) + " MiB",
    ],
    ["이전 동기화 왕복", d.syncMs == null ? null : d.syncMs + " ms"],
    ["동기화 실패 누계", d.syncFailures],
    ["미전송 로그", d.logPending == null ? null : d.logPending + "건"],
    [
      "연속 정상 실행",
      d.healthySeconds == null
        ? "—"
        : Math.floor(d.healthySeconds / 60) +
          "분 " +
          (d.healthySeconds % 60) +
          "초",
    ],
    [
      "최근 통신 단절",
      d.lastOfflineSeconds == null || !d.reconnects
        ? "—"
        : d.lastOfflineSeconds + "초",
    ],
    ["재시도 대기", d.retryInSeconds == null ? "—" : d.retryInSeconds + "초"],
    [
      "디스크 여유",
      d.availableBytes == null
        ? "—"
        : (d.availableBytes / 2 ** 30).toFixed(1) + " GiB",
    ],
    ["CPU", d.cpuModel],
    ["논리 코어", d.cpuThreads],
    ["메모리", d.total ? (d.total / 2 ** 30).toFixed(1) + " GiB" : "—"],
    [
      "자동 복구",
      d.restartLimitApplied == null
        ? "—"
        : d.retriesUsed + " / " + d.restartLimitApplied + "회",
    ],
  ];
  function download() {
    const fields = [
      "name",
      "app",
      "group",
      "agent",
      "arch",
      "os",
      "hostName",
      "cpuModel",
      "cpuThreads",
      "total",
      "memory",
      "cpu",
      "transport",
      "agentUptime",
      "processSeconds",
      "processBytes",
      "processCpu",
      "syncMs",
      "syncFailures",
      "logPending",
      "logDropped",
      "oldestLogSeconds",
      "probeCode",
      "probeMs",
      "equipment",
      "agentEvents",
      "healthySeconds",
      "retryInSeconds",
      "lastOfflineSeconds",
      "cpuHigh",
      "ramHigh",
      "diskLow",
      "watchdogMisses",
      "retriesUsed",
      "restartLimitApplied",
      "stateError",
      "availableBytes",
      "runtimeDriver",
      "runtimeImage",
      "runtimeStats",
      "runtimeSize",
      "runtimePid",
      "current",
      "generation",
      "applied",
      "restarts",
      "reconnects",
      "status",
      "failure",
      "seen",
      "logs",
    ];
    const report = Object.fromEntries(fields.map((k) => [k, d[k]]));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }),
    );
    a.download = "diagnostics-" + Date.now() + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  return (
    <article className="pane">
      <div className="row">
        <h2>{tr("Agent 진단")}</h2>
        {admin && d.pendingApproval ? (
          <button
            className="ts-button"
            disabled={busy || !d.online || !d.agent}
            onClick={async () => {
              if (
                await ask(
                  tr("원격 장치 승인"),
                  tr("승인하면 이 장치에 플로우와 환경변수를 전송하고 실행합니다."),
                  tr("승인 및 실행"),
                  false,
                  [
                    ["장치", d.name],
                    ["호스트", d.hostName || "—"],
                    ["Agent", d.agent],
                  ],
                )
              )
                run("approve-device", { id: d.id, expected: d.generation });
            }}
          >{tr("장치 승인")}</button>
        ) : (
          admin && (
            <button
              disabled={!d.logs}
              onClick={async () => {
                if (
                  await ask(
                    tr("진단 파일 다운로드"),
                    tr("최근 로그에 민감한 데이터가 포함될 수 있습니다. 공유 전에 내용을 확인하세요."),
                    tr("다운로드"),
                  )
                )
                  download();
              }}
            >
              <Download size={15} />{tr(" 진단 JSON")}</button>
          )
        )}
      </div>
      {d.pendingApproval && (
        <p>{tr("등록 승인 전에는 연결 정보만 수신합니다. 현장 장치 정보를 확인하세요.")}</p>
      )}
      {d.online &&
        [
          d.cpuHigh && "CPU 90% 이상 30초 지속",
          d.ramHigh && "메모리 90% 이상 30초 지속",
          d.diskLow && "디스크 여유 공간 확인 필요",
          d.stateError && "복구 상태 저장 실패",
        ]
          .filter(Boolean)
          .map((msg) => (
            <p role="alert" key={msg}>
              {tr(msg)}
            </p>
          ))}
      {d.healthySeconds != null && d.retriesUsed > 0 && (
        <small>{tr("5분 연속 정상 실행 시 재시도 횟수가 초기화됩니다.")}</small>
      )}
      <div className="facts">
        {facts.map(([k, v]) => (
          <div key={k}>
            <small>{tr(k)}</small>
            <b>{tr(v) ?? "—"}</b>
          </div>
        ))}
      </div>
    </article>
  );
}

export function Lifecycle({ devices, data, busy, run, fmt }) {
  const [id, set] = useState("");
  const d = devices.find((x) => x.id === id) || devices[0];
  if (!d)
    return (
      <article>
        <Empty title={tr("등록된 인스턴스가 없습니다")} />
      </article>
    );
  return (
    <>
      <article>
        <h2>{tr("런타임 관리")}</h2>
        <select
          aria-label={tr("관리 인스턴스")}
          value={d.id}
          onChange={(e) => set(e.target.value)}
        >
          {devices.map((x) => (
            <option key={x.id} value={x.id}>
              {x.app} / {x.name}
            </option>
          ))}
        </select>
        <p>
          <span
            className={
              "outcome " + (d.online && !d.failure ? "success" : "offline")
            }
          >
            {d.online ? tr(d.status) : tr("오프라인")}
          </span>{" "}
          {d.runtimeDriver} · {d.runtimeSize || tr("기본")} ·{" "}
          {d.agent || tr("Agent 대기")}
        </p>
        {d.failure && <p className="form-error">{tr(d.failure)}</p>}
        <Policy key={d.id + d.generation} {...{ d, data, busy, run }} />
      </article>
      <Backups key={d.id} {...{ d, data, busy, run, fmt }} />
    </>
  );
}
function Policy({ d, data, busy, run }) {
  const ask = useAsk();
  const disabled =
    busy ||
    !d.online ||
    !d.managerCapable ||
    d.editing ||
    d.applied !== d.generation;
  const submit = (action, title) => async (e) => {
    e.preventDefault();
    const form = Object.fromEntries(new FormData(e.currentTarget));
    if (
      await ask(
        title,
        d.name + tr("의 실행 중인 런타임을 재시작합니다."),
        tr("변경 적용"),
        false,
        action === "recovery"
          ? [["재시도", form.limit + "회"]]
          : [["프로필", form.profile || "기본"]],
      )
    )
      run("lifecycle", {
        id: d.id,
        team: d.team,
        expected: d.generation,
        action,
        ...(action === "recovery"
          ? {
              limit: Number(form.limit),
              ...(d.guardCapable
                ? {
                    reserveMiB: Number(form.reserveMiB),
                    watchdog: form.watchdog === "on",
                    watchdog5xx:
                      form.watchdog === "on" && form.watchdog5xx === "on",
                  }
                : {}),
            }
          : form),
      });
  };
  return (
    <>
      {!d.managerCapable && (
        <p>{tr("런타임 관리 기능을 지원하는 Agent 연결이 필요합니다.")}</p>
      )}
      {d.editing && <p>{tr("편집 모드를 종료한 후 설정을 변경하세요.")}</p>}
      <div className="row">
        <strong>{d.deployLocked ? tr("배포 잠김") : tr("배포 허용")}</strong>
        <button
          disabled={busy || d.editing}
          onClick={async () => {
            const label = d.deployLocked ? "배포 잠금 해제" : "배포 잠금";
            if (
              await ask(
                label,
                d.name +
                  tr(" · 플로우 배포, 편집기 열기 및 환경 설정 변경 권한을 바꿉니다. 시작과 중지는 유지됩니다."),
                label,
                true,
              )
            )
              run("lifecycle", {
                team: d.team,
                id: d.id,
                expected: d.generation,
                action: "lock",
                locked: !d.deployLocked,
              });
          }}
        >
          {d.deployLocked ? tr("배포 잠금 해제") : tr("배포 잠금")}
        </button>
        <button
          disabled={busy || d.editing}
          aria-pressed={!!d.autoBackup}
          onClick={async () => {
            const label = d.autoBackup
              ? "배포 전 백업 해제"
              : "배포 전 백업 설정";
            if (
              await ask(
                label,
                tr("이전 활성 버전의 플로우, 패키지 프로필, 환경변수와 실행 설정을 보관합니다. 자격 증명, 컨텍스트와 볼륨은 별도 백업이 필요합니다."),
                label,
                true,
              )
            )
              run("lifecycle", {
                id: d.id,
                team: d.team,
                expected: d.generation,
                action: "autoBackup",
                enabled: !d.autoBackup,
              });
          }}
        >{tr("배포 전 백업 · ")}{d.autoBackup ? tr("켜짐") : tr("꺼짐")}
        </button>
      </div>
      <hr />
      <h2>
        <RotateCw size={17} />{tr(" 장애 복구")}</h2>
      <form
        className="ops-form"
        onSubmit={submit("recovery", "자동 복구 정책 변경")}
      >
        <label>{tr("비정상 종료 시 최대 재시도 횟수")}<input
            type="number"
            name="limit"
            min="0"
            max="8"
            required
            defaultValue={d.restartLimit ?? 3}
          />
        </label>
        <small>{tr("0회는 수동 복구입니다. 1초부터 대기 시간이 두 배씩 늘어납니다. 현재")}{" "}
          {d.retriesUsed ?? 0} / {d.restartLimitApplied ?? "—"}{tr("회")}</small>
        {d.guardCapable && (
          <>
            <label>{tr("배포에 필요한 최소 여유 공간 (MiB)")}<input
                type="number"
                name="reserveMiB"
                min="0"
                max="1048576"
                required
                defaultValue={d.reserveMiB || 0}
              />
            </label>
            <small>{tr("현재 Agent 저장소 여유")}{" "}
              {Number.isFinite(d.availableBytes)
                ? Math.floor(d.availableBytes / 1048576) + " MiB"
                : tr("미확인")}{" "}{tr("· 0은 제한 없음")}</small>
            <label>
              <input
                type="checkbox"
                name="watchdog"
                defaultChecked={d.watchdog}
              />{" "}{tr("HTTP 검사 3회 연속 무응답 시 재시작")}</label>
            {d.extendedRecovery && (
              <label>
                <input
                  type="checkbox"
                  name="watchdog5xx"
                  defaultChecked={d.watchdog5xx}
                />{" "}{tr("연속 실패 횟수에 HTTP 5xx 포함")}</label>
            )}
            <small>{tr("무응답 복구를 켜면 재시도 한도를 공유합니다. 4xx는 제외합니다.")}</small>
          </>
        )}
        <button disabled={disabled}>{tr("복구 정책 변경")}</button>
      </form>
      <hr />
      <h2>
        <Package size={17} />{tr(" npm 패키지")}</h2>
      <form
        className="ops-form"
        onSubmit={submit("packages", "패키지 프로필 변경")}
      >
        <small>{tr("활성 프로필 · ")}{d.activeProfile || tr("기본")}{tr(" / 적용 버전 · v")}{d.current || 0}
        </small>
        <select
          aria-label={tr("패키지 선택")}
          name="profile"
          defaultValue={d.activeProfile || ""}
        >
          <option value="">{tr("기본 · 추가 패키지 해제")}</option>
          {data.profiles?.map((p) => (
            <option
              key={p.name}
              value={p.name}
              disabled={
                !(d.packageDownload && p.name.startsWith("pkg-")) &&
                Array.isArray(d.availableProfiles) &&
                !d.availableProfiles.includes(p.name)
              }
            >
              {!(d.packageDownload && p.name.startsWith("pkg-")) &&
              Array.isArray(d.availableProfiles) &&
              !d.availableProfiles.includes(p.name)
                ? tr("미반입 · ")
                : ""}
              {p.name} · {p.packages.join(", ")}
            </option>
          ))}
        </select>
        <small>{tr("최근 적용 플로우를 새 버전으로 배포합니다. 원격 장치에도 동일한 승인 프로필이 필요합니다.")}</small>
        <button disabled={disabled || !d.current || !d.running || !!d.failure}>{tr("패키지 적용")}</button>
      </form>
    </>
  );
}
function Backups({ d, data, run, busy, fmt }) {
  const ask = useAsk();
  const backups = data.catalog.filter(
    (x) => x.kind === "backup" && x.sourceId === d.id && x.team === d.team,
  );
  const stopped =
    d.hosted &&
    d.driver === "docker" &&
    !d.running &&
    d.status === "중지됨" &&
    d.online &&
    d.applied === d.generation;
  const perform = async (action, extra, title, message) => {
    if (
      await ask(
        title,
        message,
        title,
        ["recover", "remove-backup"].includes(action),
        [["원본", d.name]],
      )
    )
      run("lifecycle", {
        id: d.id,
        team: d.team,
        action,
        expected: d.generation,
        ...extra,
      });
  };
  return (
    <article>
      <h2>
        <HardDrive size={18} />{tr(" 백업 및 복제")}</h2>
      <p>{tr("적용 플로우와 패키지, 환경변수, 런타임 사양, 복구 정책을 저장합니다. 네트워크 설정은 복원 시 유지됩니다.")}</p>
      <div className="row">
        <button
          className="ts-button"
          disabled={busy || !d.online || !d.current || d.editing}
          onClick={() =>
            perform(
              "backup",
              {},
              "구성 백업",
              "장치의 파일과 컨텍스트는 포함되지 않습니다.",
            )
          }
        >{tr("구성 백업")}</button>
        {d.hosted && d.driver === "docker" && (
          <button
            disabled={busy || !stopped || !d.current}
            onClick={() =>
              perform(
                "backup",
                { volume: true },
                "볼륨 포함 백업",
                "/data 전체를 별도의 로컬 Docker 볼륨에 복사합니다. 인증정보가 포함될 수 있습니다.",
              )
            }
          >{tr("볼륨 포함 백업")}</button>
        )}
      </div>
      {d.hosted && d.driver === "docker" && (
        <p>{tr("데이터 볼륨을 백업하거나 복원하려면 먼저 플로우 화면에서 중지하세요.")}</p>
      )}
      {!backups.length && <Empty title={tr("저장된 백업이 없습니다")} />}
      {backups.map((b) => (
        <details key={b.id} className="line">
          <summary>
            v{b.version} · {b.volume ? tr("구성 + 볼륨") : tr("구성")} ·{" "}
            {fmt(b.created)}
          </summary>
          <form
            className="ops-form"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const clone = e.nativeEvent.submitter.value === "clone";
              perform(
                clone ? "clone" : "recover",
                {
                  backup: b.id,
                  restoreEnv: f.has("restoreEnv"),
                  ...(clone
                    ? { name: f.get("name"), port: Number(f.get("port")) }
                    : {}),
                },
                clone ? "복제 및 실행" : "복원 및 실행",
                (clone
                  ? "새 Docker 인스턴스를 외부 통신 차단 상태로 실행합니다."
                  : "현재 장치에 새 버전으로 배포합니다.") +
                  (f.has("restoreEnv")
                    ? " 저장된 환경변수를 적용합니다."
                    : "") +
                  (b.volume ? " 볼륨 내부 인증정보도 복사됩니다." : ""),
              );
            }}
          >
            <label>
              <input
                type="checkbox"
                style={{ width: "auto" }}
                name="restoreEnv"
              />{" "}{tr("백업 환경변수 적용")}</label>
            <button
              value="recover"
              formNoValidate
              disabled={busy || (b.volume && !stopped)}
            >{tr("복원 및 실행")}</button>
            <label>{tr("복제할 이름")}<input
                name="name"
                required
                maxLength={64}
                defaultValue={(d.name + " 복제본").slice(0, 64)}
              />
            </label>
            <label>{tr("로컬 Docker 포트")}<input
                type="number"
                min={1024}
                max={65535}
                name="port"
                required
              />
            </label>
            <button value="clone" disabled={busy}>{tr("복제 및 실행")}</button>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() =>
                perform(
                  "remove-backup",
                  { backup: b.id },
                  "백업 삭제",
                  "백업을 영구 삭제합니다. 복제 또는 복원한 인스턴스는 유지됩니다.",
                )
              }
            >{tr("백업 삭제")}</button>
          </form>
        </details>
      ))}
    </article>
  );
}
