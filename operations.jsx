import { tr, locale } from "./i18n.mjs";
import { FleetAdmin } from "./fleet-admin.jsx";
import { RuntimeReleases } from "./runtime-releases.jsx";
import { InstanceHosts } from "./instance-hosts.jsx";
import { CommandQueue } from "./command-queue.jsx";
import { Vault } from "./vault.jsx";
import { Provision } from "./provision.jsx";
import { Lifecycle } from "./lifecycle";
import { Empty } from "./console-ui";
import { useAsk } from "./dialogs";
import React, { useState } from "react";
const phases = {
  stopping: "원본 중지 중",
  copying: "데이터 복사 중",
  checking: "Docker 기동 확인",
  reverting: "원본 복구 중",
  failed: "이관 실패 · 원본 재시작",
  rolledBack: "원본으로 복귀",
  done: "이관 완료",
};
const states = {
  scheduled: "예약",
  running: "진행 중",
  done: "완료",
  cancelled: "취소",
  paused: "일시중지",
  blocked: "확인 필요",
};
function Runtime({ d, send, busy, stacks }) {
  const ask = useAsk();
  const migrate = d.hosted && d.driver !== "docker";
  const [mode, set] = useState(d.network?.mode || "isolated");
  const [rules, edit] = useState(
    d.network?.rules?.length ? d.network.rules : [{ ip: "", port: 1883 }],
  );
  return (
    <form
      className="ops-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const stack = form.get("stack"),
          size = form.get("size");
        if (
          await ask(
            migrate ? tr("Docker로 이관") : tr("런타임 설정 변경"),
            (migrate
              ? tr("원본을 중지하고 데이터를 복사해 Docker로 전환합니다.")
              : tr("런타임을 재시작합니다.")) +
              (mode === "bridge"
                ? tr(" 외부 네트워크에 제한 없이 연결할 수 있습니다.")
                : ""),
            migrate ? tr("이관하기") : tr("변경 및 재시작"),
            mode === "bridge",
            [
              ["장치", d.name],
              ["네트워크", mode],
              [
                "Node-RED",
                stacks.find((s) => s.id === stack)?.redVersion || "기본 이미지",
              ],
              ...(size ? [["사양", size]] : []),
            ],
          )
        )
          send("runtime", {
            id: d.id,
            expected: d.generation,
            migrate,
            ...(size ? { size } : {}),
            stack,
            network: { mode, rules },
          });
      }}
    >
      {d.managerCapable && (
        <label>{tr("CPU · 메모리 한도")}<select name="size" defaultValue={d.size || d.runtimeSize || "small"}>
            <option value="small">Small · 0.5 CPU / 512 MiB</option>
            <option value="medium">Medium · 1 CPU / 1 GiB</option>
            <option value="large">Large · 2 CPU / 2 GiB</option>
          </select>
        </label>
      )}
      <label>{tr("런타임 스택")}<select name="stack" defaultValue={d.stack || ""}>
          <option value="">{tr("장치 기본 이미지")}</option>
          {stacks.map((s) => (
            <option value={s.id} key={s.id}>
              {s.name} · Node-RED {s.redVersion} · {s.digest.slice(7, 19)}
            </option>
          ))}
        </select>
      </label>
      <label>{tr("외부 통신")}<select value={mode} onChange={(e) => set(e.target.value)}>
          <option value="isolated">{tr("격리 · 외부 통신 차단")}</option>
          <option value="restricted">{tr("제한 · 지정 TCP 대상만 허용")}</option>
          <option value="bridge">{tr("Bridge · 외부 통신 허용")}</option>
        </select>
      </label>
      {mode === "restricted" && (
        <>
          <small>{tr("TCP 포트 선택은 통신 대상만 제한합니다. 프로토콜이나 읽기·쓰기 권한은 설비에서 설정하세요.")}</small>
          {rules.map((r, i) => (
            <div key={i} className="endpoint">
              <input
                required
                aria-label={tr("대상 IP")}
                placeholder={tr("IPv4 주소")}
                value={r.ip}
                onChange={(e) =>
                  edit(
                    rules.map((x, j) =>
                      i === j ? { ...x, ip: e.target.value } : x,
                    ),
                  )
                }
              />
              <input
                list="industrial-ports"
                aria-label={tr("TCP 포트")}
                required
                type="number"
                min="1"
                max="65535"
                value={r.port}
                onChange={(e) =>
                  edit(
                    rules.map((x, j) =>
                      i === j ? { ...x, port: Number(e.target.value) } : x,
                    ),
                  )
                }
              />
              <button
                type="button"
                disabled={rules.length === 1}
                onClick={() => edit(rules.filter((_, j) => i !== j))}
              >{tr("삭제")}</button>
            </div>
          ))}
          <button
            type="button"
            disabled={rules.length >= 32}
            onClick={() => edit([...rules, { ip: "", port: 502 }])}
          >{tr("TCP 대상 추가")}</button>
          <datalist id="industrial-ports">
            {[
              [502, "Modbus TCP"],
              [1883, "MQTT"],
              [8883, "MQTT TLS"],
              [4840, "OPC UA"],
              [102, "S7"],
            ].map(([port, label]) => (
              <option key={port} value={port}>
                {tr(label)}
              </option>
            ))}
          </datalist>
          <small>{tr("허용된 연결에서는 설비 쓰기 명령도 전달될 수 있습니다.")}</small>
        </>
      )}
      {migrate && (
        <p>{tr("기존 파일은 보존합니다. 전환 중 서비스가 일시 중단됩니다.")}</p>
      )}
      <button
        className="ts-button"
        disabled={
          busy ||
          !d.online ||
          d.editing ||
          d.migration?.active ||
          !d.policyCapable
        }
      >
        {migrate ? tr("Docker로 이관") : tr("설정 적용 및 재시작")}
      </button>
    </form>
  );
}
function Campaign({ initial,devices, releases, send, busy }) {
  const ask = useAsk();
  const [key, choose] = useState(initial?.release||""),
    [group, select] = useState(initial?.group||"");
  const release = releases.find((x) => x.id === key);
  const groups = [
    ...new Set(
      devices
        .filter((d) => !d.hosted && !d.disabled && !d.pendingApproval)
        .map((d) => JSON.stringify([d.app, d.group])),
    ),
  ];
  const members = devices.filter(
    (d) => JSON.stringify([d.app, d.group]) === group,
  );
  const targets = members.filter(
    (d) =>
      !d.hosted &&
      !d.disabled &&
      !d.pendingApproval &&
      release &&
      d.managedUpdates &&
      d.targetPlatform === release.platform &&
      d.targetArch === release.arch &&
      d.agent &&
      release.version.localeCompare(d.agent, "en", { numeric: true }) > 0,
  );
  return (
    <form
      className="ops-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(e.currentTarget));
        const [app, g] = JSON.parse(group);
        if (
          await ask(
            tr("Agent 순차 업데이트"),
            targets.length +
              tr("대 중 먼저 1대에 적용합니다. 업데이트 시 서비스가 잠시 중단됩니다."),
            tr("업데이트 등록"),
          )
        )
          send("campaign", {
            id: key,
            name: f.name,
            app,
            group: g,
            ids: targets.map((t) => t.id),
            start: f.start ? Date.parse(f.start) : Date.now(),
            duration: +f.duration,
            batch: +f.batch,
            interval: +f.interval,
          });
      }}
    >
      <label>{tr("캠페인 이름")}<input name="name" required maxLength="64" />
      </label>
      <label>{tr("승인된 릴리스")}<select required value={key} onChange={(e) => choose(e.target.value)}>
          <option value="">{tr("버전 선택")}</option>
          {releases.map((r) => (
            <option key={r.id} value={r.id}>
              {r.version} · {r.platform} {r.arch} · {r.channel}
            </option>
          ))}
        </select>
      </label>
      <label>{tr("애플리케이션 / 그룹")}<select value={group} required onChange={(e) => select(e.target.value)}>
          <option value="">{tr("원격 장치 그룹 선택")}</option>
          {groups.map((g) => (
            <option key={g} value={g}>
              {JSON.parse(g).join(" / ")}
            </option>
          ))}
        </select>
      </label>
      <div className="line">
        <b>{tr("대상 ")}{targets.length}{tr("대 · 제외 ")}{members.length - targets.length}{tr("대")}</b>
        <p>
          {targets.map((t) => t.name).join(", ") ||
            tr("버전과 운영체제가 맞는 관리형 장치를 선택하세요.")}
        </p>
      </div>
      <label>{tr("첫 시작 시각 · 현지 시간 (비우면 즉시)")}<input type="datetime-local" name="start" />
      </label>
      <label>{tr("매일 허용 시간 (분)")}<input
          type="number"
          required
          min="1"
          max="1440"
          name="duration"
          defaultValue="120"
        />
      </label>
      <label>{tr("첫 1대 성공 후 회차당 장치 수")}<input
          type="number"
          required
          min="1"
          max="100"
          name="batch"
          defaultValue="5"
        />
      </label>
      <label>{tr("회차 간 관찰 시간 (분)")}<input
          type="number"
          required
          min="0"
          max="1440"
          name="interval"
          defaultValue="5"
        />
      </label>
      <button disabled={!targets.length || busy} className="ts-button">{tr("캠페인 예약")}</button>
    </form>
  );
}
export function Operations({ initial,api, data, devices, scope, run, busy, fmt }) {
  const ask = useAsk();
  const [fileError, setFileError] = useState("");
  const [tab, select] = useState(initial?.tab||0),
    [device, set] = useState("");
  const catalog = data.catalog.filter((x) => x.team === scope);
  const stacks = catalog.filter((x) => x.kind === "stack" && !x.revoked);
  const available = devices.filter(
    (x) => x.hosted || x.runtimeDriver === "docker",
  );
  const d = available.find((x) => x.id === device) || available[0];
  const send = (action, body) =>
    run("operations", { team: scope, action, ...body });
  const campaigns = data.campaigns.filter((c) => c.team === scope);
  return (
    <div className="ops">
      <div className="row ops-tabs" role="group" aria-label={tr("인프라 메뉴")}>
        {[
          "런타임 및 네트워크",
          "Agent 릴리스",
          "업데이트 캠페인",
          "복구 및 백업",
          "현장 장치 관리",
          "암호화 백업",
          "명령 큐",
          "호스트 및 인스턴스",
          "패키지 관리",
          "Node-RED 버전",
          "일괄 등록 및 보안",
        ].map((v, i) => (
          <button
            key={v}
            aria-pressed={tab===i}
            className={tab === i ? "ts-button" : ""}
            onClick={() => select(i)}
          >
            {tr(v)}
          </button>
        ))}
      </div>
      <div className="ops-cols">
        {tab === 10 && <FleetAdmin key={scope} {...{data,devices,scope,run,busy,fmt}}/>}
        {tab === 9 && <RuntimeReleases initial={initial?.id} {...{ api, run, busy, devices, fmt }} />}
        {tab === 8 && (
          <PackageCatalog
            {...{ api, run, busy }}
            profiles={data.profiles || []}
            devices={devices}
            select={select}
          />
        )}
        {tab === 7 && (
          <InstanceHosts {...{ scope, api, run, busy, fmt, data }} />
        )}
        {tab === 6 && (
          <CommandQueue {...{ data, devices, scope, api, run, busy, fmt }} />
        )}
        {tab === 5 && (
          <Vault key={scope} {...{ data, devices, scope, run, busy, fmt }} />
        )}
        {tab === 4 && (
          <Provision
            api={api}
            key={scope}
            {...{ data, devices, scope, run, busy, fmt }}
          />
        )}
        {tab === 3 && <Lifecycle {...{ devices, data, busy, run, fmt }} />}
        {tab === 0 && (
          <>
            <article>
              <h2>{tr("런타임 설정")}</h2>
              {!d ? (
                <Empty title={tr("설정할 런타임이 없습니다")}>{tr("로컬 호스팅 인스턴스 또는 Docker Agent가 필요합니다.")}</Empty>
              ) : (
                <>
                  <label>{tr("인스턴스")}<select value={d.id} onChange={(e) => set(e.target.value)}>
                      {available.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.app} / {t.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p>
                    {d.runtimeDriver || d.driver || "process"} ·{" "}
                    {d.online ? tr(d.status) : tr("오프라인")} ·{" "}
                    {d.online &&
                      tr({
                        bridge: "Bridge",
                        restricted: "TCP 제한",
                        isolated: "네트워크 격리",
                        stopped: "중지",
                      }[d.runtimeNetwork])}{" "}
                    {tr(phases[d.migration?.phase]) || ""}
                  </p>
                  {d.online && d.runtimeDriver === "docker" && (
                    <div className="facts runtime-health">
                      {[
                        ["적용 사양", d.runtimeSize],
                        ["Node-RED", d.redVersion],
                        [
                          "CPU",
                          d.runtimeStats ? d.runtimeStats.cpu + "%" : "—",
                        ],
                        [
                          "메모리",
                          d.runtimeStats ? d.runtimeStats.ram + "%" : "—",
                        ],
                        [
                          "PID 사용량",
                          d.runtimeStats ? d.runtimeStats.pids + " / 128" : "—",
                        ],
                        ["컨테이너", d.runtimeStats?.container],
                        ["이미지 ID", d.runtimeImage?.slice(7, 19)],
                        ["볼륨", d.volumeApplied?.slice(0, 12) || "기본"],
                      ].map(([k, v]) => (
                        <div key={k}>
                          <small>{tr(k)}</small>
                          <b>{tr(v) || "—"}</b>
                        </div>
                      ))}
                    </div>
                  )}
                  {d.failure && <p role="alert">{tr(d.failure)}</p>}
                  <Runtime
                    key={d.id + d.generation}
                    {...{ d, send, busy, stacks }}
                  />
                </>
              )}
            </article>
            <article>
              <h2>{tr("로컬 런타임 스택")}</h2>
              <p>{tr("서버에 준비한 이미지의 ID를 고정합니다. 원격 장치에는 같은 이미지가 필요합니다.")}</p>
              <form
                className="ops-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  send(
                    "stack",
                    Object.fromEntries(new FormData(e.currentTarget)),
                  );
                }}
              >
                <label>{tr("표시 이름")}<input name="name" placeholder="Node-RED 4" />
                </label>
                <label>{tr("로컬 이미지 태그")}<input
                    required
                    name="tag"
                    defaultValue="flow-platform-runtime:0.7"
                  />
                </label>
                <button disabled={busy}>{tr("스택 등록")}</button>
              </form>
              {!stacks.length && <Empty title={tr("등록된 스택이 없습니다")} />}
              {stacks.map((s) => (
                <div className="line" key={s.id}>
                  <b>{s.name}</b>
                  <p>
                    Node-RED {s.redVersion} · Node.js {s.nodeVersion} · {s.tag}{" "}
                    · {s.arch} · {s.digest.slice(0, 19)}
                  </p>
                  <button
                    disabled={busy}
                    onClick={async () =>
                      (await ask(
                        tr("스택 등록 해제"),
                        s.name + tr(" 스택을 새로 선택할 수 없게 됩니다."),
                        tr("등록 해제"),
                        true,
                      )) && send("revoke", { id: s.id })
                    }
                  >{tr("등록 해제")}</button>
                </div>
              ))}
            </article>
          </>
        )}
        {tab === 1 && (
          <>
            <article>
              <h2>{tr("서명된 릴리스 등록")}</h2>
              <p>{tr("장치의 배포 저장소에 게시한 release.json을 가져옵니다. 바이너리는 장치에서 직접 내려받습니다.")}</p>
              <form
                className="ops-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  try {
                    const envelope = JSON.parse(await f.get("file").text());
                    send("release", {
                      name: f.get("name"),
                      channel: f.get("channel"),
                      envelope,
                      publicKey: f.get("key"),
                    });
                  } catch {
                    setFileError("JSON 파일을 확인하세요.");
                  }
                }}
              >
                <label>{tr("릴리스 이름")}<input name="name" maxLength="64" />
                </label>
                <label>{tr("채널")}<select name="channel">
                    <option value="stable">Stable</option>
                    <option value="beta">Beta</option>
                  </select>
                </label>
                <label>
                  release.json
                  {fileError && (
                    <div role="alert" className="form-error">
                      {tr(fileError)}
                    </div>
                  )}
                  <input
                    onChange={() => setFileError("")}
                    name="file"
                    type="file"
                    required
                    accept=".json"
                  />
                </label>
                <label>{tr("검증용 Ed25519 공개키 (서버에 설정된 경우 생략)")}<textarea
                    name="key"
                    placeholder="-----BEGIN PUBLIC KEY-----"
                  />
                </label>
                <button disabled={busy} className="ts-button">{tr("서명 확인 및 등록")}</button>
              </form>
            </article>
            <article>
              <h2>{tr("릴리스 목록")}</h2>
              {!catalog.some((x) => x.kind === "release") && (
                <Empty title={tr("등록된 릴리스가 없습니다")}>{tr("서명된 릴리스를 등록하면 승인 상태를 확인할 수 있습니다.")}</Empty>
              )}
              {catalog
                .filter((x) => x.kind === "release")
                .map((x) => (
                  <div className="line" key={x.id}>
                    <b>
                      {x.name} · v{x.version}
                    </b>
                    <p>
                      {x.platform} / {x.arch} · {x.channel} ·{" "}
                      <span
                        className={
                          "outcome " +
                          (x.revoked
                            ? "cancelled"
                            : x.expires <= Date.now()
                              ? "offline"
                              : x.approved
                                ? "success"
                                : "pending")
                        }
                      >
                        {x.revoked
                          ? tr("철회")
                          : x.expires <= Date.now()
                            ? tr("만료")
                            : x.approved
                              ? tr("승인")
                              : tr("승인 대기")}
                      </span>{" "}
                    </p>
                    <small>{tr("만료 ")}{fmt(x.expires)}{tr(" · 공개키 ")}{x.keyId.slice(0, 12)}
                    </small>
                    <p>SHA-256 {x.sha256}</p>
                    {!x.revoked && (
                      <div className="row">
                        {!x.approved && (
                          <button
                            disabled={busy}
                            onClick={() => send("approve", { id: x.id })}
                          >{tr("승인")}</button>
                        )}
                        <button
                          disabled={busy}
                          onClick={async () =>
                            (await ask(
                              tr("릴리스 철회"),
                              x.name +
                                tr(" 릴리스를 사용하는 후속 자동 배포를 중단합니다."),
                              tr("철회하기"),
                              true,
                            )) && send("revoke", { id: x.id })
                          }
                        >{tr("철회")}</button>
                      </div>
                    )}
                  </div>
                ))}
            </article>
          </>
        )}
        {tab === 2 && (
          <>
            <article>
              <h2>{tr("단계별 업데이트")}</h2>
              <Campaign initial={initial?.tab===2?initial:null}
                {...{ devices, send, busy }}
                releases={catalog.filter(
                  (r) =>
                    r.kind === "release" &&
                    r.approved &&
                    !r.revoked &&
                    r.expires > Date.now(),
                )}
              />
            </article>
            <article>
              <h2>{tr("캠페인 · ")}{campaigns.length}{tr("건")}</h2>
              {!campaigns.length && (
                <Empty title={tr("등록된 캠페인이 없습니다")}>{tr("단계별 업데이트를 등록하면 진행 상황이 표시됩니다.")}</Empty>
              )}
              {campaigns.map((c) => (
                <div className="line" key={c.id}>
                  <b>
                    {c.name}{" "}
                    <span className={"outcome " + c.status}>
                      {tr(states[c.status])}
                    </span>
                  </b>
                  <p>
                    {c.app} / {c.group} · v{c.version} · {c.wave}{tr("차")}</p>
                  <small>
                    {fmt(c.start)}{tr("부터 24시간마다 ")}{c.duration}{tr("분")}</small>
                  <p>
                    {c.targets.filter((t) => t.done).length}/{c.targets.length}{tr("대 성공 ")}{c.reason && <strong role="alert"> · {tr(c.reason)}</strong>}
                  </p>
                  {c.targets.map((t) => (
                    <p key={t.id}>
                      {t.name} ·{" "}
                      {t.done
                        ? tr("성공")
                        : t.verifySince
                          ? c.status === "blocked" || c.status === "paused"
                            ? tr("교체 완료 · 정상 상태 확인 보류")
                            : tr("교체 완료 · ") + fmt(t.verifySince + 300000) + tr("까지 정상 상태 확인")
                          : tr(t.error) || (t.job ? tr("결과 대기") : tr("예정"))}
                    </p>
                  ))}
                  {!["done", "cancelled"].includes(c.status) && (
                    <div className="row">
                      {["blocked", "paused"].includes(c.status) ? (
                        <button
                          disabled={busy}
                          onClick={() => send("resume", { id: c.id })}
                        >
                          {c.targets.some(t => t.verifySince) && !c.targets.some(t => t.error)
                            ? tr("상태 재확인 및 재개")
                            : tr("재시도 및 재개")}
                        </button>
                      ) : (
                        <button
                          disabled={busy}
                          onClick={() => send("pause", { id: c.id })}
                        >{tr("일시중지")}</button>
                      )}
                      <button
                        disabled={busy}
                        onClick={async () =>
                          (await ask(
                            tr("다음 회차 취소"),
                            c.name + tr("의 이미 발행된 요청은 유지됩니다."),
                            tr("회차 취소"),
                            true,
                          )) && send("cancel", { id: c.id })
                        }
                      >{tr("취소")}</button>
                    </div>
                  )}
                </div>
              ))}
            </article>
          </>
        )}
      </div>
    </div>
  );
}

function PackageCatalog({ profiles, devices, select, api, run, busy }) {
  const ask = useAsk();
  const [pending, setPending] = useState([]),
    [error, setError] = useState("");
  const load = () =>
    api("packages", { action: "list" })
      .then((r) => setPending(r.pending))
      .catch((e) => setError(e.message));
  React.useEffect(() => {
    load();
  }, []);
  const act = async (action, name, bundle) => {
    const label = {
      upload: "등록",
      approve: "승인",
      reject: "반려",
      revoke: "승인 철회",
    }[action];
    if (
      await ask(
        tr("패키지 ") + tr(label),
        action === "approve"
          ? tr("배포 시 장치에서 코드가 실행됩니다. 신뢰하는 빌드 담당자가 제공한 ID와 대조하세요.")
          : tr("선택한 패키지를 ") + tr(label) + tr("합니다."),
        label,
        action !== "upload",
        [["ID", name]],
      )
    )
      run("packages", { action, name, bundle }, load);
  };
  return (
    <>
      <article>
        <h2>{tr("반입 심사 · ")}{pending.length}</h2>
        <input
          type="file"
          aria-label={tr("폐쇄망 패키지 등록")}
          accept=".flowpkg"
          disabled={busy}
          onChange={async (e) => {
            const f = e.target.files[0];
            e.target.value = "";
            if (!f) return;
            setError("");
            try {
              if (f.size > 11 * 1024 * 1024) throw Error();
              const b = JSON.parse(await f.text());
              if (!/^pkg-[a-f0-9]{40}$/.test(b.name)) throw Error();
              await act("upload", b.name, b);
            } catch {
              setError(tr("11 MiB 이하의 .flowpkg 파일을 선택하세요."));
            }
          }}
        />
        {error && <p role="alert">{tr(error)}</p>}
        {pending.map((p) => (
          <div
            className="package-entry"
            key={p.name}
            style={{ overflowWrap: "anywhere" }}
          >
            <hr />
            <code>{p.name}</code>
            <p>
              {new Date(p.created).toLocaleString(locale())} ·{" "}
              {p.audit
                ? tr("취약점 ") +
                  p.audit.total +
                  tr("건 · 높음 ") +
                  p.audit.high +
                  tr(" · 심각 ") +
                  p.audit.critical
                : tr("미검사")}
            </p>
            {p.inventory.map((m, i) => (
              <p key={i}>
                {m.name}@{m.version} · {m.license}
              </p>
            ))}
            <div className="row">
              <button
                disabled={
                  busy || !p.audit || !!p.audit.high || !!p.audit.critical
                }
                className="ts-button"
                onClick={() => act("approve", p.name)}
              >{tr("승인")}</button>
              <button disabled={busy} onClick={() => act("reject", p.name)}>{tr("반려")}</button>
            </div>
          </div>
        ))}
        <hr />
        <h2>{tr("승인 패키지 · ")}{profiles.length}</h2>
        <small>{tr("관리자가 반입한 프로필입니다. 패키지 적용은 복구 및 백업에서 진행합니다.")}</small>
        {profiles.map(({ name, packages, review }) => (
          <div
            className="package-entry"
            key={name}
            style={{ overflowWrap: "anywhere" }}
          >
            <hr />
            <strong>{packages.join(", ")}</strong>
            <p>{name}</p>
            {review && (
              <button disabled={busy} onClick={() => act("revoke", name)}>{tr("승인 철회")}</button>
            )}
            <small>
              {review ? tr("폐쇄망 번들") : tr("로컬 프로필")} ·{" "}
              {review?.audit
                ? tr("취약점 ") +
                  review.audit.total +
                  tr("건 · 높음 ") +
                  review.audit.high +
                  tr("건 · 심각 ") +
                  review.audit.critical +
                  tr("건")
                : tr("취약점 미검사")}
            </small>
            {review && (
              <details>
                <summary>{tr("의존성 및 라이선스 · ")}{review.inventory.length}{tr("개")}</summary>
                {review.inventory.map((p, i) => (
                  <p key={i}>
                    {p.name}@{p.version} · {p.license} · Node-RED {p.requires}
                  </p>
                ))}
              </details>
            )}
          </div>
        ))}
      </article>
      <article>
        <div className="row">
          <h2>{tr("장치별 패키지")}</h2>
          <button onClick={() => select(3)}>{tr("패키지 적용")}</button>
        </div>
        <small>{tr("마지막 배포에서 확인한 프로필 패키지입니다. 수동 설치 항목은 제외됩니다.")}</small>
        {!devices.length && <p>{tr("등록된 장치가 없습니다.")}</p>}
        {devices.map((d) => (
          <div
            className="package-entry"
            key={d.id}
            style={{ overflowWrap: "anywhere" }}
          >
            <hr />
            <strong>{d.name}</strong>
            <p>
              {d.activeProfile || tr("기본")} · Node-RED {d.redVersion || tr("미확인")}
            </p>
            {d.packageInventory?.length ? (
              <details open>
                <summary>{tr("설치 확인 · ")}{d.packageInventory.length}{tr("개")}</summary>
                {d.packageInventory.map((p, i) => (
                  <p key={i}>
                    {p.name}@{p.version} · {p.license}
                  </p>
                ))}
              </details>
            ) : (
              <small>
                {d.activeProfile ? tr("설치 목록 미보고") : tr("추가 프로필 없음")}
              </small>
            )}
            {d.packageInventory &&
              profiles
                .find((p) => p.name === d.activeProfile)
                ?.packages.filter(
                  (s) =>
                    !d.packageInventory.some(
                      (i) => i.name + "@" + i.version === s,
                    ),
                )
                .map((s) => <p key={s}>{tr("누락 또는 버전 불일치 · ")}{s}</p>)}
            {d.availableProfiles &&
              profiles
                .filter((p) => !d.availableProfiles.includes(p.name))
                .map((p) => (
                  <p key={p.name}>
                    {d.packageDownload && p.name.startsWith("pkg-")
                      ? tr("배포 시 다운로드")
                      : tr("미반입")}{" "}
                    · {p.name}
                  </p>
                ))}
          </div>
        ))}
      </article>
    </>
  );
}
