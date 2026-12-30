import { tr } from "./i18n.mjs";
import { installerTarget } from "./installer-target.mjs";
import React, { useState } from "react";
import { useAsk } from "./dialogs";
function InstallerPicker({ api }) {
  const [offline, setOffline] = useState(false);
  const [target, setTarget] = useState(null);
  React.useEffect(() => { void installerTarget(navigator).then(setTarget); }, []);
  const [files, setFiles] = useState(null);
  const [error, fail] = useState("");
  const [active, select] = useState("");
  React.useEffect(() => {
    api("installers", { action: "list" })
      .then(setFiles)
      .catch((e) => fail(e.message));
  }, [api]);
  const visible = files?.filter(f => !!f.offline === offline);
  const recommended = offline ? target?.replace(/\./, "-offline.") : target;
  function signature(file) {
    const a = document.createElement("a");
    a.href = "data:application/octet-stream;base64," + file.signature;
    a.download = file.name + ".sig";
    a.click();
  }
  async function save(file) {
    select(file.name);
    fail("");
    try {
      const res = await fetch("/installers", {
        method: "POST",
        headers: { Authorization: "Bearer " + sessionStorage.getItem("key") },
        body: JSON.stringify({ action: "download", name: file.name }),
      });
      if (res.status === 409) throw Error(tr("설치 파일 서명이 유효하지 않습니다."));
      if (!res.ok) throw Error(tr("설치 파일을 받을 수 없습니다."));
      const blob = await res.blob();
      const hash = await crypto.subtle.digest(
        "SHA-256",
        await blob.arrayBuffer(),
      );
      if (
        Array.from(new Uint8Array(hash), (n) =>
          n.toString(16).padStart(2, "0"),
        ).join("") !== file.sha256
      )
        throw Error(tr("다운로드한 파일의 체크섬이 일치하지 않습니다."));
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch (e) {
      fail(e.message);
    } finally {
      select("");
    }
  }
  return (
    <details className="line">
      <summary>{tr("Device Agent 설치 파일")}</summary>
      <label>{tr("설치 방식")}{" "}
        <select value={offline ? "offline" : "online"} onChange={e => setOffline(e.target.value === "offline")}>
          <option value="online">{tr("기본 · 첫 실행 시 런타임 다운로드")}</option>
          <option value="offline">{tr("오프라인 · Node-RED 런타임 포함")}</option>
        </select>
      </label>
      {offline && <p>{tr("인터넷 없이 기본 Node-RED를 설치합니다. 장치 등록과 승인에는 사내 Flow Platform 연결이 필요합니다.")}</p>}
      <p>{tr("대상 PC에 맞는 파일을 내려받으세요. 다운로드 전에 SHA-256을 검증합니다.")}{recommended && visible?.some(f => f.name === recommended)
          ? tr("추천은 현재 브라우저를 연 PC 기준입니다. 원격 장비는 해당 장비의 OS와 CPU를 확인하세요.")
          : tr("대상 장비의 OS와 CPU를 직접 확인하세요. Intel·AMD 64비트는 x64, Apple Silicon은 ARM64입니다.")}
      </p>
      {visible?.length === 0 && <p>{tr("이 서버의 CA로 만든 설치 파일이 없습니다.")}</p>}
      {visible?.sort((a,b) => Number(b.name === recommended) - Number(a.name === recommended)).map((f) => (
        <div className="row" key={f.name}>
        <button disabled={!!active} onClick={() => save(f)}>
          {active === f.name
            ? tr("검증 중…")
            : (recommended === f.name ? tr("이 PC 추천 · ") : "") + f.label + " · " + (f.size / 1048576).toFixed(1) + " MiB"}
        </button>
        {f.signature && <button onClick={() => signature(f)}>{tr("서명 파일 (.sig)")}</button>}
        </div>
      ))}
      {visible?.some(f => f.signature) && <small>{tr("서명 파일은 별도로 전달받은 공개키로 설치 전에 검증하세요.")}</small>}
      {error && <p role="alert">{tr(error)}</p>}
    </details>
  );
}
export function SetupKey({ ticket, now, hide }) {
  const [show, reveal] = useState(false),
    [notice, setNotice] = useState("");
  const seconds = Math.max(0, Math.ceil((ticket.expires - now) / 1000));
  const combined = ticket.host
    ? "FP1:" + ticket.host + ":" + ticket.code
    : null;
  async function copy(value, label) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(tr(label) + tr(" 복사 완료 · 설치 후 클립보드를 비우세요."));
    } catch {
      reveal(true);
      setNotice(tr("복사 권한이 없습니다. 표시된 값을 직접 복사하세요."));
    }
  }
  return (
    <div className="setup-key">
      <div className="row">
        <strong>{tr("설치 키 발급 완료")}</strong>
        <small>
          {Math.floor(seconds / 60)}{tr("분 ")}{seconds % 60}{tr("초 남음")}</small>
      </div>
      {combined ? (
        <>
          <div>{tr("등록 서버 ")}<b>{ticket.host}</b>
          </div>
          {/^(127\.|localhost$)/i.test(ticket.host) && (
            <strong>{tr("이 주소는 관리 서버와 같은 PC에서만 연결됩니다.")}</strong>
          )}
          <small>{tr("설치 키를 코드 칸에 붙여넣으세요. Windows에서는 서버 칸을 비워 둡니다.")}</small>
          <button
            className="ts-button"
            onClick={() => copy(combined, "설치 키")}
          >{tr("설치 키 복사")}</button>
        </>
      ) : (
        <p>{tr("서버 주소를 확인할 수 없습니다. 설치 시 주소와 등록 코드를 따로 입력하세요.")}</p>
      )}
      <div className="row">
        <button onClick={() => copy(ticket.code, "등록 코드")}>{tr("기존 등록 코드 복사")}</button>
        <button onClick={() => reveal(!show)}>
          {show ? tr("값 가리기") : tr("값 보기")}
        </button>
      </div>
      {show && (
        <div>
          {combined && (
            <p>{tr("설치 키 ")}<code>{combined}</code>
            </p>
          )}{tr("등록 코드 ")}<code>{ticket.code}</code>
        </div>
      )}
      {notice && <small role="status">{tr(notice)}</small>}
      <small>{tr("이 화면을 닫으면 다시 확인할 수 없습니다. 등록 후 장치와 인증서 지문을 확인하고 승인하세요.")}</small>
      <button onClick={hide}>{tr("코드 숨기기")}</button>
    </div>
  );
}
export function Provision({ api, data, devices, scope, run, busy, fmt }) {
  const ask = useAsk();
  const [code, setCode] = useState(null),
    [target, choose] = useState(""),
    [selected, setGroup] = useState(""),
    [error, fail] = useState("");
  const catalog = data.catalog.filter((c) => c.team === scope);
  const remote = devices.filter((d) => !d.hosted);
  const [tracking, track] = useState("");
  const invitation = catalog.find(
    (x) => x.kind === "enrollment" && x.id === tracking,
  );
  const enrolled = remote.find((x) => x.id === invitation?.device);
  React.useEffect(() => {
    if (enrolled?.id) choose(enrolled.id);
  }, [enrolled?.id]);
  React.useEffect(() => {
    if (
      code &&
      (code.expires <= data.serverTime ||
        invitation?.used ||
        invitation?.revoked)
    )
      setCode(null);
  }, [code, invitation?.used, invitation?.revoked, data.serverTime]);
  const d =
    remote.find((x) => x.id === target) ||
    remote.find((x) => x.pendingApproval && !x.disabled) ||
    remote.find((x) => !x.disabled) ||
    remote[0];
  const ready = devices.filter((x) => !x.disabled && !x.pendingApproval);
  const groupKey = (x) => JSON.stringify([x.app, x.group]);
  const groups = [...new Set(ready.map(groupKey))];
  const members = ready.filter(
    (x) => groupKey(x) === (groups.includes(selected) ? selected : groups[0]),
  );
  const send = (action, body, cb) =>
    run("provision", { action, team: scope, ...body }, cb);
  const pending = catalog.filter(
    (c) =>
      c.kind === "enrollment" &&
      !c.revoked &&
      !c.used &&
      c.expires > data.serverTime,
  );
  const backups = catalog.filter(
    (c) =>
      c.kind === "backup" &&
      !c.volume &&
      remote.some(
        (x) =>
          x.id === c.sourceId &&
          x.id !== d?.id &&
          x.app === d?.app &&
          x.group === d?.group &&
          !x.replacedBy &&
          !x.pendingApproval,
      ),
  );
  return (
    <>
      <div className="ops">
        <article>
          <h2>{tr("일회성 장치 등록")}</h2>
          <p>{tr("현장에서 코드를 사용하면 장치가 자동 등록됩니다. 승인 후에만 실행 설정이 전달됩니다.")}</p>
          {data.pkiEnabled && <InstallerPicker api={api} />}
          {!data.pkiEnabled ? (
            <p>{tr("서버의 FLOW_PKI_DIR 설정을 확인하세요.")}</p>
          ) : (
            <form
              className="ops-form"
              onSubmit={(e) => {
                e.preventDefault();
                send(
                  "invite",
                  Object.fromEntries(new FormData(e.currentTarget)),
                  (ticket) => {
                    setCode(ticket);
                    track(ticket.id);
                  },
                );
              }}
            >
              <label>{tr("장치명")}<input
                  required
                  maxLength="64"
                  name="name"
                  placeholder={tr("예) 압축기 A")}
                />
              </label>
              <div className="two">
                <label>{tr("앱")}<input
                    required
                    name="app"
                    maxLength="64"
                    defaultValue={d?.app || "기본 앱"}
                  />
                </label>
                <label>{tr("그룹")}<input
                    required
                    name="group"
                    maxLength="64"
                    defaultValue={d?.group || "개발"}
                  />
                </label>
              </div>
              <label>{tr("장치 승인 후 실행")}<select name="initialRuntime" defaultValue="node-red">
                  <option value="node-red">{tr("Agent와 Node-RED 실행")}</option>
                  <option value="agent">{tr("Agent만 실행 · Node-RED는 나중에 배포")}</option>
                </select>
              </label>
              <button className="ts-button" disabled={busy}>{tr("등록 코드 발급")}</button>
            </form>
          )}
          {code && pending.some((x) => x.id === code.id) && (
            <SetupKey
              key={code.id}
              ticket={code}
              now={data.serverTime}
              hide={() => setCode(null)}
            />
          )}
          {invitation && (
            <div className="setup-tracker" role="status">
              <b>{invitation.name}</b>
              <p>
                {invitation.revoked
                  ? tr("등록 취소됨")
                  : enrolled?.disabled
                    ? tr("장치 사용 중지")
                    : enrolled?.pendingApproval
                      ? enrolled.online
                        ? tr("3 / 4 · 연결됨 · 장치 정보 확인 후 승인하세요.")
                        : tr("2 / 4 · 인증서 발급 완료 · Agent 연결 대기")
                      : enrolled
                        ? enrolled.online &&
                          enrolled.applied === enrolled.generation
                          ? tr("4 / 4 · 승인 및 설정 적용 완료")
                          : tr("4 / 4 · 승인 완료 · 설정 적용 대기")
                        : invitation.used
                          ? tr("등록 정보 확인 중")
                          : invitation.expires <= data.serverTime
                            ? tr("만료됨 · 새 코드를 발급하세요.")
                            : tr("1 / 4 · 설치 대기 중")}
              </p>
              {enrolled && (
                <button
                  onClick={() => {
                    choose(enrolled.id);
                    document
                      .getElementById("enrollment-approval")
                      ?.scrollIntoView({ block: "center" });
                  }}
                >{tr("장치 정보 확인")}</button>
              )}
            </div>
          )}
          {pending.map((x) => (
            <div className="line" key={x.id}>
              <strong>{x.name}</strong>
              <small>
                {x.app} / {x.group} · {fmt(x.expires)}{tr(" 만료")}</small>
              <button
                disabled={busy}
                onClick={async () => {
                  if (
                    await ask(
                      tr("등록 코드 취소"),
                      x.name + tr("의 미사용 코드를 폐기합니다."),
                      tr("코드 취소"),
                      true,
                    )
                  )
                    send("cancel", { id: x.id });
                }}
              >{tr("코드 취소")}</button>
            </div>
          ))}
        </article>
        <article>
          <h2>{tr("그룹 환경변수")}</h2>
          {!members.length ? (
            <p>{tr("사용 가능한 장치가 없습니다.")}</p>
          ) : (
            <form
              className="ops-form"
              onSubmit={async (e) => {
                e.preventDefault();
                fail("");
                let patch;
                try {
                  patch = JSON.parse(
                    new FormData(e.currentTarget).get("patch"),
                  );
                  if (
                    !patch ||
                    Array.isArray(patch) ||
                    typeof patch !== "object" ||
                    !Object.keys(patch).length
                  )
                    throw Error();
                } catch {
                  return fail(tr("JSON 객체 형식으로 입력하세요."));
                }
                const form = e.currentTarget;
                if (
                  await ask(
                    tr("환경변수 일괄 변경"),
                    members.map((x) => x.name).join(", ") +
                      tr(" 장치에 적용합니다. 실행 중인 런타임은 재시작될 수 있습니다."),
                    tr("일괄 적용"),
                    true,
                  )
                )
                  send(
                    "environment",
                    {
                      app: members[0].app,
                      group: members[0].group,
                      expected: Object.fromEntries(
                        members.map((x) => [x.id, x.generation]),
                      ),
                      patch,
                    },
                    () => {
                      form.elements.patch.value = "";
                    },
                  );
              }}
            >
              <label>{tr("대상 그룹")}<select
                  value={groupKey(members[0])}
                  onChange={(e) => setGroup(e.target.value)}
                >
                  {groups.map((k) => (
                    <option key={k} value={k}>
                      {JSON.parse(k).join(" / ")}
                    </option>
                  ))}
                </select>
              </label>
              <label>{tr("변경 항목")}<textarea
                  name="patch"
                  rows="3"
                  required
                  placeholder={'{"FLOW_LINE":"A","FLOW_OLD":null}'}
                />
              </label>
              <small>{tr("문자열은 추가 또는 수정하고 null은 삭제합니다. 지정하지 않은 값은 유지합니다.")}</small>
              {error && <p role="alert">{tr(error)}</p>}
              <button disabled={busy}>{members.length}{tr("대에 적용")}</button>
            </form>
          )}
        </article>
      </div>
      <div className="ops">
        <article>
          <h2 id="enrollment-approval">{tr("장치 승인 및 인증서")}</h2>
          {!d ? (
            <p>{tr("원격 장치가 등록되면 인증 상태를 확인할 수 있습니다.")}</p>
          ) : (
            <>
              <select
                aria-label={tr("인증 장치")}
                value={d.id}
                onChange={(e) => choose(e.target.value)}
              >
                {remote.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} ·{" "}
                    {x.disabled
                      ? tr("사용 중지")
                      : x.pendingApproval
                        ? tr("승인 대기")
                        : x.online
                          ? tr("온라인")
                          : tr("오프라인")}
                  </option>
                ))}
              </select>
              <p>
                {d.app} / {d.group} · {d.hostName || tr("호스트 정보 대기")} ·{" "}
                {d.agent || "—"}
              </p>
              {d.identity ? (
                <>
                  <strong>
                    {d.disabled
                      ? tr("폐기됨")
                      : d.identity.expires <= data.serverTime
                        ? tr("만료됨")
                        : tr("장치 인증서")}{" "}
                    · {fmt(d.identity.expires)}{tr(" 만료")}</strong>
                  <small>{tr("SHA-256 지문")}</small>
                  <p>
                    <code>{d.identity.fingerprint}</code>
                  </p>
                  <small>
                    {d.autoRenew
                      ? tr("만료 14일 전부터 온라인 상태에서 자동 갱신됩니다.")
                      : tr("현장에서 enroll.mjs의 renew 명령으로 갱신할 수 있습니다.")}
                  </small>
                </>
              ) : (
                <p>{tr("기존 토큰 인증 장치")}</p>
              )}
              <div className="row">
                {d.pendingApproval && !d.disabled && (
                  <button
                    className="ts-button"
                    disabled={busy || !d.online}
                    onClick={async () => {
                      if (
                        await ask(
                          tr("장치 승인"),
                          d.name +
                            tr("의 인증서 지문과 호스트 정보를 현장과 대조했는지 확인하세요."),
                          tr("승인"),
                        )
                      )
                        run("approve-device", {
                          id: d.id,
                          expected: d.generation,
                        });
                    }}
                  >{tr("장치 승인")}</button>
                )}
                {d.identity && !d.disabled && (
                  <button
                    disabled={busy}
                    onClick={async () => {
                      if (
                        await ask(
                          tr("장치 인증서 폐기"),
                          d.name +
                            tr("의 플랫폼 연결을 차단합니다. 오프라인 실행 중인 프로세스는 현장에서 중지해야 합니다."),
                          tr("폐기"),
                          true,
                        )
                      )
                        send("revoke", {
                          id: d.id,
                          expected: d.generation,
                          fingerprint: d.identity.fingerprint,
                        });
                    }}
                  >{tr("인증서 폐기")}</button>
                )}
              </div>
            </>
          )}
        </article>
        <article>
          <h2>{tr("교체 장치 복원")}</h2>
          <p>{tr("위에서 선택한 장치에 동일 그룹의 원격 백업을 적용합니다. 원본 장치의 인증은 폐기됩니다.")}</p>
          {!d?.identity ||
          d.pendingApproval ||
          d.disabled ||
          !d.online ||
          d.versions.length > 0 ? (
            <small>{tr("승인된 온라인 장치 중 배포 이력이 없는 장치를 선택하세요.")}</small>
          ) : !backups.length ? (
            <small>{tr("복원할 원격 백업이 없습니다.")}</small>
          ) : (
            backups.map((b) => {
              const old = remote.find((x) => x.id === b.sourceId);
              return (
                <div className="line" key={b.id}>
                  <strong>
                    {old.name} v{b.version} → {d.name}
                  </strong>
                  <small>
                    {fmt(b.created)} ·{" "}
                    {old.online ? tr("원본 연결 중") : tr("원본 오프라인")}
                  </small>
                  <button
                    disabled={
                      busy || old.online || data.serverTime - old.seen < 15000
                    }
                    onClick={async () => {
                      if (
                        await ask(
                          tr("교체 장치 복원"),
                          old.name +
                            tr("의 현장 프로세스를 중지했는지 확인하세요. 기존 인증을 폐기하고 플로우, 패키지 프로필, 환경변수와 재시작 한도를 ") +
                            d.name +
                            tr("에 적용합니다. 볼륨은 포함되지 않습니다."),
                          tr("복원 실행"),
                          true,
                        )
                      )
                        send("replace", {
                          id: d.id,
                          expected: d.generation,
                          previous: old.generation,
                          backup: b.id,
                        });
                    }}
                  >{tr("교체 복원")}</button>
                </div>
              );
            })
          )}
        </article>
      </div>
    </>
  );
}
