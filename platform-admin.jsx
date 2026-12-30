import { tr, locale } from "./i18n.mjs";
import React, { useEffect, useState } from "react";
import { useAsk } from "./dialogs";
const fields = {
  blockDeploy: "직접 배포·복원 차단 (예약 포함)",
  blockEditor: "편집기 접근 차단",
  blockControl: "시작·중지·재시작 차단",
  blockPipeline: "파이프라인 작업 차단",
  approval: "마지막 단계에 생성자 외 관리자 승인 필수",
};
const size = (n) =>
  (n / 1048576).toLocaleString(locale(), { maximumFractionDigits: 1 }) + " MiB";
const date = (n) => new Date(n).toLocaleDateString(locale());
export function PlatformAdmin({ data, team, devices, api, run, busy }) {
  const ask = useAsk();
  const rows = data.catalog.filter((x) => x.team === team);
  const policy = rows.find((x) => x.kind === "operator-policy");
  const [flags, set] = useState(() =>
    Object.fromEntries(Object.keys(fields).map((k) => [k, !!policy?.[k]])),
  );
  const [secret, show] = useState("");
  const [status, update] = useState(null);
  const [tick, reload] = useState(0);
  useEffect(() => {
    let active = true;
    api("platform-status")
      .then((s) => active && update(s))
      .catch((e) => active && update({ error: e.message }));
    return () => {
      active = false;
    };
  }, [tick]);
  const certs = [
    ...(status?.certificates || []),
    ...devices
      .filter((d) => d.team === team && d.identity && !d.identity.revoked)
      .map((d) => ({
        ...d.identity,
        name: d.name,
        id: d.id,
        generation: d.generation,
      })),
  ].sort((a, b) => a.expires - b.expires);
  return (
    <div className="platform-grid">
      {data.trafficEnabled && <Traffic {...{ api, run, busy, devices, ask }} />}
      <article>
        <div className="row">
          <h2>{tr("플랫폼 서버")}</h2>
          <button onClick={() => reload(tick + 1)}>{tr("새로고침")}</button>
        </div>
        {!status
          ? tr("조회 중…")
          : tr(status.error) || (
              <>
                <p>
                  Node.js {status.node}{tr(" · 가동 ")}{Math.floor(status.uptime / 60)}{tr("분 · DB 조회 ")}{status.latency} ms
                </p>
                <div className="platform-stats">
                  {[
                    ["프로세스 메모리", status.rss],
                    ["전체 데이터베이스", status.bytes],
                    ["플랫폼 테이블", status.platform],
                  ].map(([name, n]) => (
                    <div key={name}>
                      <small>{tr(name)}</small>
                      <h2>{size(n)}</h2>
                    </div>
                  ))}
                </div>
              </>
            )}
        {status?.dataEngine && <EngineStatus engine={status.dataEngine} />}
        <h2>{tr("인증서 만료 일정")}</h2>
        {status?.renewal?.enabled && (
          <p role={status.renewal.failed ? "alert" : undefined}>
            {status.renewal.failed
              ? tr("서버 인증서 갱신 실패 · CA와 서버 키를 확인하세요.")
              : tr("서버 인증서 자동 갱신 활성 · 만료 30일 전")}{" "}
            {status.renewal.renewed &&
              tr("최근 갱신 ") + date(status.renewal.renewed)}
          </p>
        )}
        {!certs.length && <small>{tr("등록된 인증서가 없습니다.")}</small>}
        {certs.map((c) => {
          const days = Math.ceil((c.expires - data.serverTime) / 86400000);
          return (
            <div className="row" key={c.id || c.name}>
              <span title={c.fingerprint}>{c.name}</span>
              <strong
                className={
                  c.error || days <= 30 || c.starts > data.serverTime
                    ? "cert-warning"
                    : ""
                }
              >
                {c.error
                  ? tr("읽기 실패")
                  : c.starts > data.serverTime
                    ? tr("유효 기간 전")
                    : days <= 0
                      ? tr("만료")
                      : date(c.expires) + " · " + days + tr("일 남음")}
              </strong>
              {c.id && (
                <button
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await ask(
                        c.name + tr(" 인증서 폐기"),
                        tr("장치 연결과 편집기가 비활성화됩니다. 다시 연결하려면 재등록이 필요합니다."),
                        tr("폐기"),
                        true,
                      )
                    )
                      run("provision", {
                        action: "revoke",
                        team,
                        id: c.id,
                        expected: c.generation,
                        fingerprint: c.fingerprint,
                      });
                  }}
                >{tr("폐기")}</button>
              )}
            </div>
          );
        })}
      </article>
      <article>
        <h2>{team}{tr(" · 운영자 권한과 배포 승인")}</h2>
        <p>{tr("승인 규칙은 관리자와 기존 파이프라인에도 적용됩니다. 운영자의 우회 배포를 막으려면 직접 배포와 편집기도 차단하세요.")}</p>
        {Object.entries(fields).map(([k, label]) => (
          <label key={k}>
            <input
              type="checkbox"
              checked={flags[k]}
              onChange={(e) => set({ ...flags, [k]: e.target.checked })}
            />{" "}
            {tr(label)}
          </label>
        ))}
        <button
          disabled={busy}
          className="ts-button"
          onClick={() => run("operator-policy", { team, ...flags })}
        >{tr("정책 저장")}</button>
      </article>
      <article>
        <div className="row">
          <h2>{tr("외부 연동 · API 키")}</h2>
          <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
            OpenAPI JSON
          </a>
        </div>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            run(
              "api-keys",
              {
                team,
                action: "issue",
                name: f.get("name"),
                app: f.get("app"),
                days: Number(f.get("days")),
                assetScope:f.get("assetScope").trim(),industrial: f.has("industrial"),invoke: f.has("invoke"),
                control: f.has("control"),
                deploy: f.has("deploy"),
              },
              (r) => show(r.secret),
            );
          }}
        >
          <input required name="name" maxLength="64" placeholder={tr("연동 이름")} />
          <select name="app" aria-label={tr("연동 범위")}>
            <option value="">{tr("팀 전체")}</option>
            {data.projects
              .filter((p) => p.team === team)
              .map((p) => (
                <option key={p.name}>{p.name}</option>
              ))}
          </select>
          <select name="days" aria-label={tr("유효 기간")}>
            {[7, 30, 90].map((n) => (
              <option key={n} value={n}>
                {n}{tr("일")}</option>
            ))}
          </select>
          <label>
            <input type="checkbox" name="control" />{tr(" 시작·중지·재시작")}</label>
          <label>
            <input type="checkbox" name="deploy" />{tr(" 스냅샷 배포")}</label>
          <label><input type="checkbox" name="industrial" />{tr(" 설비 조회")}</label>
          <input name="assetScope" aria-label={tr("설비 범위")} placeholder={tr("설비 범위 키 · 빈칸은 팀 전체")} maxLength={128}/>
          <label><input type="checkbox" name="invoke" />{tr(" 설비 호출")}</label>
          <small>{tr("제어·배포는 프로젝트를 선택하세요. 설비 권한은 팀 전체에서만 발급되며 호출에는 설비 조회가 필요합니다. 설비 범위 키는 UNS 탐색기의 외부 연동 정보에서 복사하세요.")}</small>
          <button disabled={busy || !!secret}>{tr("API 키 발급")}</button>
        </form>
        {secret && (
          <div>
            <p>{tr("지금만 표시됩니다. 안전한 곳에 저장하세요.")}</p>
            <input readOnly value={secret} onFocus={(e) => e.target.select()} />
            <button onClick={() => show("")}>{tr("키 닫기")}</button>
          </div>
        )}
        {rows
          .filter((k) => k.kind === "integration-key")
          .map((k) => (
            <div className="row" key={k.id}>
              <span>
                {k.name} · {k.app || tr("팀 전체")}{tr(" · 조회")}{k.control && tr(" · 제어")}
                {k.deploy && tr(" · 배포")}{k.industrial && tr(" · 설비 조회 ")+(k.assetScope||tr("전체"))}{k.invoke && tr(" · 설비 호출")}
              </span>
              {k.revoked ? (
                tr("폐기됨")
              ) : k.expires <= data.serverTime ? (
                tr("만료됨")
              ) : (
                <>
                  <small>{date(k.expires)}{tr(" 만료")}</small>
                  <button
                    disabled={busy}
                    onClick={async () => {
                      if (
                        await ask(
                          k.name + tr(" 키 폐기"),
                          tr("이 키를 사용하는 연동이 즉시 중단됩니다."),
                          tr("폐기"),
                          true,
                        )
                      ) {
                        show("");
                        run("api-keys", { action: "revoke", team, id: k.id });
                      }
                    }}
                  >{tr("키 폐기")}</button>
                </>
              )}
            </div>
          ))}
      </article>
    </div>
  );
}
function Traffic({ api, run, busy, devices, ask }) {
  const [state, set] = useState();
  useEffect(() => {
    let alive = true;
    async function read() {
      try {
        const r = await api("traffic", { action: "status" });
        if (alive) set(r);
      } catch {
        if (alive) set(null);
      }
    }
    read();
    const timer = setInterval(read, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [api]);
  if (!state) return <article>{tr("전환 상태 확인 중")}</article>;
  if (!state.slots.some((s) => devices.some((d) => d.id === s.id))) return null;
  return (
    <article>
      <h2>{tr("Blue-Green · HTTP 전환")}</h2>
      <p>
        127.0.0.1:{state.port}
        {state.path}{tr(" · 장애 시 대기 장치로 전환하고 복구 후 우선 장치로 돌아갑니다.")}</p>
      {state.slots.map((s, i) => {
        const d = devices.find((d) => d.id === s.id);
        return (
          <div key={s.id} className="row">
            <b>
              {i ? "Green" : "Blue"} · {s.name}
            </b>
            <span>
              {state.active === s.id
                ? tr("서비스 중")
                : s.ready
                  ? tr("대기")
                  : tr("검사 중")}
            </span>
            <button
              disabled={busy || !d || !s.ready || state.preferred === s.id}
              onClick={async () => {
                if (
                  await ask(
                    s.name + tr(" 우선 전환"),
                    tr("이후 요청부터 해당 장치에 전달합니다."),
                    tr("전환"),
                  )
                )
                  run(
                    "traffic",
                    {
                      action: "switch",
                      id: s.id,
                      revision: state.revision,
                      expected: d.generation,
                    },
                    () =>
                      api("traffic", { action: "status" })
                        .then(set)
                        .catch(() => set(null)),
                  );
              }}
            >
              {state.preferred === s.id ? tr("우선 장치") : tr("우선 전환")}
            </button>
          </div>
        );
      })}
    </article>
  );
}

function EngineStatus({ engine }) {
  const messages = {
    online: "연결됨",
    disabled: "미설정",
    config: "포트와 서비스 키 파일을 확인하세요.",
    auth: "서비스 키가 일치하지 않습니다.",
    incompatible: "데이터 서버의 API 버전을 확인하세요.",
    offline: "데이터 서버에 연결할 수 없습니다.",
  };
  return (
    <section className="line">
      <div className="row">
        <h2>{tr("산업 데이터 서버")}</h2>
        <strong>{tr(messages[engine.state])}</strong>
      </div>
      {engine.state === "online" && <>
        <p>Java {engine.java}{tr(" · 메모리 태그 ")}{engine.tags.toLocaleString(locale())} / {engine.capacity.toLocaleString(locale())}{tr("개")}</p>
        <p>{tr("갱신 ")}{engine.updated.toLocaleString(locale())}{tr("건 · 중복 및 지연 제외 ")}{engine.ignored.toLocaleString(locale())}{tr("건")}</p>
        <small>{engine.lastReceived ? tr("최근 수신 ") + new Date(engine.lastReceived).toLocaleString(locale()) : tr("첫 데이터 수신 대기 중")}</small>
      </>}
    </section>
  );
}
