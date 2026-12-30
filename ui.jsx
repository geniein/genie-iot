import {errorMessages} from "./error-codes.mjs";
import { tr, locale, setLanguage } from "./i18n.mjs";
import { useTranslation } from "react-i18next";
import Usage from "./usage";
import { Boards } from "./boards.jsx";
import { Industrial } from "./industrial.jsx";
import { listen } from "./overview-events.mjs";
import {UpdateCenter,QuickFind} from "./update-center.jsx";
import {ConfigFiles} from "./managed-config.jsx";
import { PlatformAdmin } from "./platform-admin.jsx";
import { DeviceGroups } from "./device-groups.jsx";
import { LogView } from "./log-view";
import { Software } from "./software";
import { Waves } from "./waves.jsx";
import { AgentInfo } from "./lifecycle";
import {
  DraftCompare,
  DeployReview,
  EditorTools,
  validFlow,
} from "./flow-review";
import { DataTable, Empty, DeviceStatus, OverviewSkeleton } from "./console-ui";
import { useFeedback, Progress, taskLabel } from "./feedback";
import { useAsk, ActionProvider } from "./dialogs";
import { Operations } from "./operations.jsx";
import { Monitor, incidents, names } from "./monitor.jsx";
import { Restore, Deliveries, PipelineRun } from "./deliveries.jsx";
import { Topology } from "./topology";
import { AccessScreen, AccessManagement } from "./access.jsx";
import { Members, PasswordForm, Jobs } from "./management";
import { Projects, Inspector, Compare, Records } from "./workspace";
import { Layers3, Sun, Moon } from "lucide-react";
import "./theme.css";
import "./dark.css";
import "./workbench.css";
import {WorkspaceNav,titleFor,views} from "./workspace-nav";
import { Dashboard } from "./dashboard";
import React, { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
const params = new URLSearchParams(location.search);
if (params.has("created")) history.replaceState(null, "", "/");
const incoming = location.hash.match(/^#(invite|reset)=([a-f0-9]{48})$/);
const link = incoming ? { kind: incoming[1], code: incoming[2] } : null;
const ticket = location.hash.startsWith("#ticket=")
  ? location.hash.slice(8)
  : null;
if (ticket || link) {
  sessionStorage.removeItem("key");
  history.replaceState(null, "", "/");
} else if (location.hash) {
  sessionStorage.setItem("key", location.hash.slice(1));
  history.replaceState(null, "", "/");
}
async function api(route, data = {}) {
  const res = await fetch("/" + route, {
    method: "POST",
    headers: { Authorization: "Bearer " + sessionStorage.getItem("key") },
    body: JSON.stringify(data),
  }).catch(() => {
    throw Error(tr("서버에 연결하지 못했습니다. 네트워크 상태를 확인하세요."));
  });
  const result = await res.json();
  if (!res.ok) {
    const code=res.headers.get("X-Flow-Error-Code");
    const detail=Object.hasOwn(errorMessages,code)?errorMessages[code]:result.error;
    throw Object.assign(Error(detail || "다시 로그인하세요."), {status:res.status,code});
  }
  return result;
}
const sample = [
  { id: "main", type: "tab", label: "Hello Flow" },
  {
    id: "input",
    type: "http in",
    z: "main",
    method: "get",
    url: "/hello",
    x: 110,
    y: 80,
    wires: [["msg"]],
  },
  {
    id: "msg",
    type: "change",
    z: "main",
    rules: [
      { t: "set", p: "payload", pt: "msg", to: "Hello Flow", tot: "str" },
    ],
    x: 320,
    y: 80,
    wires: [["out"]],
  },
  { id: "out", type: "http response", z: "main", x: 510, y: 80, wires: [] },
];
const fmt = (x) => new Date(x).toLocaleString(locale());
const pretty = (x) => JSON.stringify(x, null, 2);
function App({ initialMessage, mfa }) {
  const ask = useAsk();
  const boardDirty=useRef(false);
  const leaveBoard=()=>ask(tr("대시보드 편집 종료"),tr("저장하지 않은 변경 사항이 사라집니다."),tr("나가기"),true);
  const [dark, setDark] = useState(
    () => document.documentElement.dataset.theme === "dark",
  );
  useEffect(() => {
    function sync(event) {
      if (event.key === "flow-theme" || event.key === null) {
        const theme = event.newValue === "dark" ? "dark" : "light";
        document.documentElement.dataset.theme = theme;
        setDark(theme === "dark");
      }
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  const {i18n}=useTranslation();
  const themeToggle = (
    <div className="display-options">
      <select className="language-picker" aria-label={i18n.language==="ko"?"언어":"Language"}
        value={i18n.language} onChange={e=>setLanguage(e.target.value)}>
        <option value="ko" lang="ko">한국어</option>
        <option value="en" lang="en">English</option>
      </select>
    <button
      type="button"
      className="theme-switch"
      aria-pressed={dark}
      aria-label={tr("다크 모드")}
      title={dark ? tr("라이트 모드로 전환") : tr("다크 모드로 전환")}
      onClick={() => {
        const theme = dark ? "light" : "dark";
        document.documentElement.dataset.theme = theme;
        setDark(!dark);
        try {
          localStorage.setItem("flow-theme", theme);
        } catch {}
      }}
    >
      {dark ? (
        <Sun aria-hidden="true" size={17} />
      ) : (
        <Moon aria-hidden="true" size={17} />
      )}
      <span>{dark ? tr("밝게") : tr("어둡게")}</span>
    </button>
    </div>
  );
  const [data, set] = useState(null),
    [opsFocus,focusOps]=useState(null),
    [softwareFocus, focusSoftware] = useState(""),
    [team, T] = useState(params.has("board")?params.get("team")||"":""),
    [id, I] = useState(""),
    [industrialTab,changeIndustrialTab]=useState(13),
    [page, P] = useState(params.has("board")?"설비 대시보드":"개요"),
    [msg] = useState(initialMessage),
    [syncError, setSyncError] = useState(""),
    [task, setTask] = useState(""),
    [modal, setModal] = useState(null),
    [formError, setError] = useState(""),
    [q, Q] = useState(""),
    [group, G] = useState(""),
    [checks, changeChecks] = useState({}),
    [profiles, changeProfiles] = useState({}),
    [drafts, D] = useState({}),
    [busy, B] = useState(false);
  useEffect(()=>{
    const active=document.querySelector("nav button.active")
    if(!active)return
    const nav=active.parentElement
    const r=active.getBoundingClientRect(),bounds=nav.getBoundingClientRect()
    if(r.bottom>bounds.bottom)nav.scrollTop+=r.bottom-bounds.bottom+8
    if(r.top<bounds.top)nav.scrollTop+=r.top-bounds.top-8
    if(r.right>bounds.right)nav.scrollLeft+=r.right-bounds.right+8
    if(r.left<bounds.left)nav.scrollLeft+=r.left-bounds.left-8
  },[page,data?.role])
  const { show, accepted, toasts } = useFeedback(data);
  const warn = (detail) => show("error", tr("확인이 필요합니다"), detail);
  const seq = useRef(0),
    cached = useRef(null),
    focus = useRef("");
  const [due, when] = useState("");
  focus.current =
    id ||
    data?.devices.find((x) => x.team === (team || data.teams[0]))?.id ||
    "";

  const [notify, enableNotify] = useState(false);
  const waveAlerts = useRef(null);
  useEffect(() => {
    if (!data?.waves) return;
    const previous = waveAlerts.current;
    const failures = data.waves.filter((w) =>
      ["partial", "blocked", "restoreFailed"].includes(w.status),
    );
    waveAlerts.current = new Set(failures.map((w) => w.id + w.status));
    if (!previous) return;
    for (const w of failures) {
      if (previous.has(w.id + w.status) || w.team !== (team || data.teams[0]))
        continue;
      const detail = w.app + " · " + w.group + " · " + w.message;
      show("error", tr("순차 배포 확인 필요"), detail, w.id);
      if (notify) {
        try {
          new Notification("Flow Platform · 순차 배포", {
            body: detail,
            tag: w.id,
          });
        } catch {
          enableNotify(false);
        }
      }
    }
  }, [data, team, notify]);
  const previousAlerts = useRef(null);
  useEffect(() => {
    if (!data) return;
    const active = incidents(
      data.devices.filter((d) => d.team === (team || data.teams[0])),
    ).filter((e) => !e.resolved && !e.acknowledged);
    const previous = previousAlerts.current;
    previousAlerts.current = new Set(active.map((e) => e.id));
    if (!notify || !previous) return;
    const added = active.filter((e) => !previous.has(e.id));
    if (!added.length) return;
    try {
      const notice = new Notification(
        "Flow Platform · 새 장애 " + added.length + "건",
        {
          body: added[0].d.name + " · 모니터링에서 확인하세요.",
          tag: "flow-alerts",
        },
      );
      notice.onclick = () => {
        window.focus();
        P("모니터링");
        notice.close();
      };
    } catch {
      enableNotify(false);
      warn(tr("브라우저 알림을 사용할 수 없습니다."));
    }
  }, [data, team, notify]);
  async function refresh() {
    const n = ++seq.current;
    try {
      const prior = cached.current;
      const result = await api("overview", {
        revision: prior?.revision,
        cursor: prior?.cursor,
        focus: focus.current,
      });
      if (n !== seq.current) return;
      if (result.updates) {
        const rows = new Map(result.updates.map((r) => [r.id, r]));
        cached.current = {
          ...prior,
          cursor: result.cursor,
          serverTime: result.serverTime,
          devices: prior.devices.map((d) => {
            const row = rows.get(d.id);
            if (!row)
              return d.online && result.serverTime - d.seen >= 8000
                ? { ...d, online: false }
                : d;
            return { ...d, ...row, live: row.live };
          }),
        };
      } else cached.current = result;
      setSyncError("");
      set(cached.current);
    } catch (e) {
      if (n === seq.current) {
        setSyncError(e.message);
        if (e.status === 401) {
          sessionStorage.removeItem("key");
          location.reload();
        }
      }
    }
  }
  const sessionKey = sessionStorage.getItem("key");
  useEffect(() => {
    if (!sessionKey) return;
    refresh();
    return listen(refresh);
  }, [sessionKey]);
  if (!data && sessionStorage.getItem("key") && !syncError)
    return <OverviewSkeleton />;
  if (!data)
    return (
      <AccessScreen
        {...{ api, themeToggle, ticket, mfa, link, refresh }}
        message={tr(msg) || tr(syncError)}
        created={params.has("created")}
      />
    );
  if (params.has("setup") && data.access?.setup)
    return (
      <AccessScreen key="setup" setup {...{ api, themeToggle, refresh }} />
    );
  const admin = data.role === "admin",
    canRegister = data.role !== "viewer";
  const scope = data.teams.includes(team)?team:data.teams[0];
  const devices = data.devices.filter((x) => x.team === scope),
    d = devices.find((x) => x.id === id) || devices[0];
  const editorSnapshot = data.library.find(
    (x) => x.sourceId === d?.id && x.editorSequence,
  );
  const write = canRegister && (admin || !d?.hosted);
  const app = devices.filter(
    (x) => !x.disabled && !x.pendingApproval && x.app === d?.app,
  );
  const rules = (data.catalog || []).filter(
    (x) => x.team === scope && x.kind === "device-group",
  );
  const list = devices.filter((x) =>
    [x.name, x.app, x.group, ...(x.tags || [])]
      .join(" ")
      .toLowerCase()
      .includes(q.toLowerCase()),
  );
  const targets = group ? app.filter((x) => x.group === group) : d ? [d] : [];
  const latest = d?.versions.at(-1)?.flows || sample;
  const healthPath = checks[d?.id] ?? d?.versions.at(-1)?.healthPath ?? "";
  const setCheck = (v) => changeChecks((old) => ({ ...old, [d.id]: v }));
  const profile = profiles[d?.id] ?? d?.versions.at(-1)?.profile ?? "";
  const setProfile = (v) => changeProfiles((old) => ({ ...old, [d.id]: v }));
  const draft = drafts[d?.id] ?? pretty(latest);
  function edit(v) {
    D((old) => ({ ...old, [d.id]: v }));
  }
  const toggleEditor = async () =>
    (await ask(
      d.editing ? tr("편집 모드 종료") : tr("편집 모드 시작"),
      d.name +
        tr("의 Node-RED를 재시작합니다.") +
        (d.editing
          ? tr(" 아직 Deploy하지 않은 변경은 저장되지 않습니다.")
          : tr(" 편집기에서 Deploy하면 장치에 즉시 적용됩니다.")),
      d.editing ? tr("종료하기") : tr("시작하기"),
    )) &&
    run(
      "editor",
      { id: d.id, enabled: !d.editing },
      (r) =>
        r.password &&
        U({
          title: "편집기 · admin",
          value: r.password,
          note: "재시작 후 로그인하세요. 비밀번호는 한 번만 표시됩니다.",
        }),
    );
  const openEditor = async () => {
    const w = window.open("about:blank", "_blank");
    try {
      const result = await api("editor-ticket", {
        id: d.id,
      });
      if (w) {
        w.opener = null;
        w.location.replace(result.url);
      } else warn(tr("팝업을 허용하세요."));
    } catch (e) {
      w?.close();
      warn(e.message);
    }
  };
  async function select(id) {
    if(boardDirty.current&&!await leaveBoard())return;
    I(id);
    G("");
    when("");
    P("장치 상세");
  }
  async function run(route, body, callback) {
    if (busy) return;
    B(true);
    setTask(taskLabel(route, body));
    setError("");
    try {
      if (["queue", "command"].includes(route))
        body.requestId ??= crypto.randomUUID();
      const result = await api(route, body);
      if (route === "password" || route === "rotate-admin") {
        sessionStorage.removeItem("key");
        location.reload();
        return;
      }
      accepted(route, body, result);
      await refresh();
      U(null);
      callback?.(result);
    } catch (e) {
      if (modal) setError(e.message);
      else show("error", tr(taskLabel(route, body)) + tr(" 실패"), e.message);
    } finally {
      B(false);
    }
  }
  function U(next) {
    setError("");
    setModal(next);
  }
  async function cmd(action, scheduled = false) {
    if (scheduled && (!due || Date.parse(due) <= Date.now()))
      return warn(tr("미래의 예약 시각을 입력하세요."));
    let flows;
    if (action === "deploy") {
      try {
        flows = JSON.parse(draft);
      } catch {
        return warn(tr("JSON 문법을 확인하세요."));
      }
      if (targets.some((t) => t.deployLocked))
        return warn(tr("대상에 배포 잠금 장치가 있습니다."));
      if (!validFlow(flows))
        return warn(tr("고유한 ID와 type이 있는 노드 배열과 tab이 필요합니다."));
      if (
        !targets.length ||
        !(await ask(
          scheduled ? tr("플로우 배포 예약") : tr("플로우 배포"),
          scheduled
            ? tr("예약 시각에 대상 장치의 전체 플로우를 교체하고 실행합니다.")
            : tr("대상 장치의 전체 플로우를 교체하고 즉시 실행합니다."),
          scheduled ? tr("예약하기") : tr("배포 및 실행"),
          false,
          [
            [
              "대상 장치 · " + targets.length + "대",
              targets.map((x) => x.name).join(", "),
            ],
            ...(healthPath ? [["상태 확인", healthPath]] : []),
            ...(scheduled
              ? [["예약 시각", new Date(due).toLocaleString(locale())]]
              : []),
          ],
          undefined,
          <DeployReview
            catalog={data.profiles || []}
            targets={targets}
            after={{ flows, healthPath, profile }}
          />,
        ))
      )
        return;
    }
    run(
      scheduled ? "schedule" : "command",
      {
        action,
        due: scheduled ? Date.parse(due) : undefined,
        expected: Object.fromEntries(
          [d, ...targets].map((x) => [x.id, x.generation]),
        ),
        profile,
        healthPath,
        id: d.id,
        flows,
        group: flows ? group : undefined,
        ids: targets.map((x) => x.id),
      },
      scheduled
        ? () => {
            when("");
            P("배포 예약");
          }
        : undefined,
    );
  }
  function showKey(secret) {
    U({
      title: "장치 연결",
      value: "DEVICE_TOKEN=" + secret + " npm run agent",
      note: "장치에서 실행하세요. 토큰은 이 창에서만 확인할 수 있습니다.",
    });
  }
  function submit(e) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget));
    if (modal === "account" || modal === "project")
      return run(modal, { ...f, team: scope });
    if (modal === "register") {
      f.pendingApproval = f.pendingApproval === "on";
      if (!f.port) delete f.port;
      else f.port = Number(f.port);
      run("register", { ...f, team: scope }, (r) => {
        select(r.id);
        P(f.pendingApproval ? "장치 상세" : "플로우");
        if (r.secret) showKey(r.secret);
      });
    } else if (modal === "invite")
      run("invite", { ...f, team: scope }, (r) =>
        U({
          title: "팀 접근 주소",
          value: location.origin + "/#" + r.secret,
          note: "이 주소를 소유한 사람은 선택한 역할로 접근할 수 있습니다.",
        }),
      );
    else if (modal === "team")
      run("team", f, () => {
        T(f.name.trim());
        I("");
        P("인스턴스");
      });
    else if (modal === "snapshot") {
      try {
        run(
          "snapshot",
          {
            ...f,
            includeEnv: f.includeEnv === "on",
            expected: d.generation,
            healthPath,
            profile,
            id: d.id,
            flows: JSON.parse(draft),
          },
          () => P("라이브러리"),
        );
      } catch {
        setError(tr("JSON 문법을 확인하세요."));
      }
    }
  }
  const unread = incidents(devices).filter(
    (e) => !e.acknowledged && !e.resolved,
  );
  const tabs = [
    "개요",
    "애플리케이션",
    "인스턴스",
    "플로우",
    "라이브러리",
    "파이프라인",
    "운영 로그",
    "설정",
    "감사 기록",
    "배포 예약",
    "배포 결과",
    "모니터링",
    ...(admin ? ["팀 관리", "인프라 운영", "소프트웨어", "플랫폼 관리","업데이트 센터","산업 데이터","사용량 및 비용"] : []),
    ...(!data.project||admin?["설비 대시보드"]:[]),
  ];
  async function go(page){
    if(page!=="설비 대시보드"&&boardDirty.current&&!await leaveBoard())return;
    focusSoftware("")
    focusOps(null)
    P(page)
  }
  function manage(x){
    if(x.kind==="software"){
      focusSoftware(x.id||"")
      P("소프트웨어")
    }else{
      focusOps({tab:x.kind==="runtime"?9:x.id?2:1,id:x.id,group:x.id?JSON.stringify([x.app,x.group]):"",release:x.release})
      P("인프라 운영")
    }
  }
  const status = (x) =>
    x.pendingApproval
      ? "등록 승인 대기"
      : !x.online
        ? x.seen
          ? "오프라인"
          : "연결 대기 중"
        : x.failure
          ? "배포 확인 필요"
          : x.applied !== x.generation
            ? "적용 대기"
            : x.status;
  return (
    <>
      {toasts}
      {busy && !modal && (
        <div className="task-floating">
          <Progress>{tr(task)}{tr(" 요청 중")}</Progress>
        </div>
      )}
      <header>
        <strong>
          <Layers3 color="var(--rail-highlight)" size={24} /> Flow Platform
        </strong>
        <div className="row">
          <span>
            {admin
              ? data.name
              : data.name +
                " · " +
                (data.role === "operator" ? tr("운영자") : tr("조회자"))}
          </span>
          <QuickFind key={scope} devices={devices} select={select}
            tabs={admin?[...tabs,...views,"설비 모델링"]:tabs}
            go={title=>{
              const i=title==="설비 모델링"?1:views.indexOf(title);
              if(admin&&i>=0){changeIndustrialTab(i);go("산업 데이터");}
              else go(title);
            }}/>
          {themeToggle}
          {data.account && (
            <button onClick={() => U("password")}>{tr("비밀번호 변경")}</button>
          )}
          <button
            onClick={async () => {
              try {
                await api("logout");
              } catch (e) {
                show("error", tr("로그아웃 실패"), e.message);
                return;
              }
              sessionStorage.removeItem("key");
              location.reload();
            }}
          >{tr("로그아웃")}</button>
          <select
            aria-label={tr("팀")}
            value={scope}
            onChange={async(e) => {
              const nextTeam=e.target.value;
              if(boardDirty.current&&!await leaveBoard())return;
              previousAlerts.current = null;
              T(nextTeam);
              I("");
              G("");
              P("개요");
              Q("");
            }}
          >
            {data.teams.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </div>
      </header>
      <main>
        <div className="row">
          <div>
            <small>{scope}{tr(" / 운영 콘솔")}</small>
            <h1>{page==="산업 데이터"?tr(titleFor(industrialTab)):tr(page)}</h1>
          </div>
          {canRegister && page!=="산업 데이터" && page!=="사용량 및 비용" && page!=="설비 대시보드" && (
            <button
              className="ts-button"
              id="add"
              onClick={() => U("register")}
            >{tr("＋ 인스턴스 등록")}</button>
          )}
        </div>
        <WorkspaceNav {...{tabs,page,go}} tab={industrialTab} changeTab={changeIndustrialTab}/>
        {unread.length > 0 && page !== "모니터링" && (
          <div className="incident-banner row" role="status">
            <b>{tr("미확인 장애 ")}{unread.length}{tr("건")}</b>
            <span>
              {unread[0].d.name} · {tr(names[unread[0].kind])}
            </span>
            <button onClick={() => P("모니터링")}>{tr("알림 보기")}</button>
          </div>
        )}
        {syncError && (
          <div className="form-error" role="alert">{tr("최신 상태를 가져오지 못했습니다. 자동으로 다시 시도합니다.")}{" "}
            {tr(syncError)}
          </div>
        )}
        {page === "모니터링" ? (
          <Monitor
            initialId={d?.id}
            key={scope}
            toggleNotify={async () => {
              if (notify) return enableNotify(false);
              if (
                "Notification" in window &&
                (await Notification.requestPermission()) === "granted"
              )
                enableNotify(true);
              else warn(tr("브라우저 알림 권한이 필요합니다."));
            }}
            api={api}
            team={scope}
            channels={data.channels}
            notify={notify}
            {...{ devices, select, fmt, run, busy, admin, canRegister }}
          />
        ) : page === "개요" ? (
          <Dashboard
            key={scope}
            pipelines={data.pipelines.filter((p) => p.team === scope)}
            now={data.serverTime}
            choose={(id) => {
              I(id);
              G("");
              when("");
            }}
            {...{ devices, d, select, P, fmt }}
          />
        ) : page === "애플리케이션" ? (
          <Projects
            key={scope}
            projects={data.projects.filter((p) => p.team === scope)}
            {...{ devices, admin, U, select, status }}
          />
        ) : page === "인스턴스" ? (
          <article>
            <div className="row">
              <h2>{tr("인스턴스 ")}{list.length}{tr("대 · 온라인")}{" "}
                {list.filter((x) => x.online).length}{tr("대")}</h2>
              <input
                type="search"
                placeholder={tr("장치, 앱, 그룹, 태그 검색")}
                value={q}
                onChange={(e) => Q(e.target.value)}
              />
            </div>
            {admin && (
              <DeviceGroups
                key={scope}
                team={scope}
                {...{ devices, rules, run, busy }}
              />
            )}
            {list.length ? (
              <DataTable
                title={tr("인스턴스")}
                headers={[
                  "이름 / 유형",
                  "앱 / 그룹",
                  "현재 상태",
                  "적용 / 목표",
                ]}
                rows={list}
                cells={(x) => [
                  <>
                    <button className="link" onClick={() => select(x.id)}>
                      {x.name}
                    </button>
                    <small>{x.hosted ? tr("호스팅") : tr("원격")}</small>
                  </>,
                  <>
                    {x.app}
                    <small>{x.group}</small>
                    {x.tags?.length > 0 && (
                      <small>{x.tags.map((t) => "#" + t).join(" ")}</small>
                    )}
                  </>,
                  <DeviceStatus device={x} status={status} />,
                  <>
                    {x.current == null ? "—" : "v" + x.current} / v
                    {x.versions.length}
                  </>,
                ]}
              />
            ) : q ? (
              <Empty title={tr("검색 결과가 없습니다")} reset={() => Q("")}>{tr("장치 이름, 앱 또는 그룹을 다시 확인하세요.")}</Empty>
            ) : (
              <Empty title={tr("등록한 인스턴스가 없습니다")}>
                {canRegister
                  ? tr("상단의 인스턴스 등록 버튼으로 첫 장치를 연결하세요.")
                  : tr("장치가 등록되면 이곳에 표시됩니다.")}
              </Empty>
            )}
          </article>
        ) : page === "배포 결과" ? (
          <Deliveries {...{ devices, admin, canRegister, fmt, run, busy, P }} />
        ) : page === "배포 예약" ? (
          <Jobs {...{ data, scope, busy, run }} />
        ) : page === "소프트웨어" && admin ? (
          <Software
            rules={rules}
            initialDevice={softwareFocus}
            key={scope}
            memberId={data.memberId}
            {...{ scope, devices, run, api, busy }}
          />
        ) : page === "인프라 운영" && admin ? (
          <Operations initial={opsFocus}
            api={api}
            key={scope}
            {...{ data, devices, scope, run, busy, fmt }}
          />
        ) : page==="업데이트 센터" && admin ? (
          <UpdateCenter snapshot={data} key={scope} team={scope} {...{api,run,busy,select,manage}}/>
        ) : page === "설비 대시보드" ? (
          <Boards dirty={boardDirty} key={scope} team={scope} admin={admin} api={api} initial={params.get("team")===scope?params.get("board"):null}/>
        ) : page === "사용량 및 비용" && admin ? (
          <Usage key={scope} team={scope} api={api}/>
        ) : page === "산업 데이터" && admin ? (
          <Industrial tab={industrialTab} changeTab={changeIndustrialTab} key={scope} team={scope} api={api} />
        ) : page === "플랫폼 관리" && admin ? (
          <PlatformAdmin key={scope} team={scope} {...{data,api,run,busy,devices}} />
        ) : page === "팀 관리" && admin ? (
          <>
            <AccessManagement
              key={"access" + scope}
              {...{ data, scope, run, busy, U }}
            />
            <Members key={scope} {...{ data, scope, run, busy, U }} />
          </>
        ) : page === "감사 기록" ? (
          <Records
            key={scope}
            audit={data.audit.filter((x) => x.team === scope)}
          />
        ) : !d ? (
          <article>
            <Empty title={tr("인스턴스가 필요합니다")}>
              {canRegister
                ? tr("상단에서 인스턴스를 등록한 뒤 이용하세요.")
                : tr("등록된 인스턴스가 없습니다.")}
            </Empty>
          </article>
        ) : (
          <>
            <div className="row">
              <select
                aria-label={tr("인스턴스")}
                value={d.id}
                onChange={(e) => {
                  I(e.target.value);
                  when("");
                  G("");
                }}
              >
                {devices.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.app} / {x.group} / {x.name}
                  </option>
                ))}
              </select>
              <DeviceStatus detail device={d} status={status} />
            </div>
            <div className="submenu">
              {[
                "장치 상세",
                "플로우",
                "라이브러리",
                "파이프라인",
                "운영 로그",
                "설정",
              ].map((tab) => (
                <button
                  key={tab}
                  className={tab === page ? "current" : ""}
                  onClick={() => P(tab)}
                >
                  {tr(tab)}
                </button>
              ))}
            </div>
            {d.pendingApproval && <AgentInfo {...{ d, admin, busy, run }} />}
            {page === "장치 상세" && (
              <Inspector
                key={d.id}
                now={data.serverTime}
                {...{
                  d,
                  P,
                  status,
                  admin,
                  canRegister,
                  api,
                  write,
                  openEditor,
                  toggleEditor,
                  busy,
                }}
                apps={(data.catalog || []).filter(
                  (x) => x.kind === "software-plan" && x.device === d.id,
                )}
                software={() => {
                  focusSoftware(d.id);
                  P("소프트웨어");
                }}
                diagnostics={
                  !d.pendingApproval && (
                    <><AgentInfo {...{ d, admin, busy, run }} />
                    {admin && d.configCapable && <ConfigFiles key={d.id} config={data.catalog.find(x=>x.kind==="managed-config"&&x.device===d.id)} {...{d,busy,run}}/>}</>
                  )
                }
              />
            )}
            {page === "플로우" && (
              <section className="flow-studio">
                <article>
                  <div className="row">
                    <h2>{tr("플로우 초안")}</h2>
                    <small>
                      {draft !== pretty(latest)
                        ? tr("수정한 초안")
                        : d.versions.length
                          ? "v" + d.versions.length
                          : tr("예제 · GET /hello")}
                    </small>
                  </div>
                  <Topology key={d.id} draft={draft} />
                  <DraftCompare
                    key={"compare-" + d.id}
                    {...{ d, draft, healthPath, profile }}
                  />
                  <label htmlFor="editor">{tr("플로우 JSON")}</label>
                  <textarea
                    aria-label={tr("플로우 JSON")}
                    id="editor"
                    value={draft}
                    readOnly={!write}
                    spellCheck={false}
                    onChange={(e) => edit(e.target.value)}
                  />
                  {write && (
                    <>
                      <div className="row">
                        <button disabled={busy} onClick={async()=>{
                          try{const r=await api("preflight",{flows:JSON.parse(draft),healthPath});show("success",tr("실행 전 검사 통과"),r.nodes+tr("개 항목 · Function ")+r.functions+tr("개 · HTTP 경로 ")+r.routes+tr("개. 실제 장치 동작은 배포 후 확인하세요."))}
                          catch(e){warn(e.message)}
                        }}>{tr("배포 전 검사")}</button>
                        <label>{tr("HTTP 상태 확인 (선택)")}<input
                            value={healthPath}
                            placeholder="/health"
                            onChange={(e) => setCheck(e.target.value)}
                          />
                        </label>
                      </div>
                      <div className="row">
                        <label>{tr("패키지 프로필")}<input
                            list="approved-profiles"
                            placeholder={tr("기본 구성")}
                            value={profile}
                            onChange={(e) => setProfile(e.target.value)}
                          />
                          <datalist id="approved-profiles">
                            {data.profiles?.map((p) => (
                              <option key={p.name} value={p.name}>
                                {p.packages.join(", ")}
                              </option>
                            ))}
                          </datalist>
                        </label>
                        <button
                          onClick={() => {
                            edit(pretty(latest));
                            setCheck(d.versions.at(-1)?.healthPath || "");
                            setProfile(d.versions.at(-1)?.profile || "");
                          }}
                        >{tr("초기화")}</button>
                        <button onClick={() => U("snapshot")}>{tr("스냅샷 저장")}</button>
                      </div>
                      <hr />
                      <div className="row">
                        <select
                          aria-label={tr("배포 대상")}
                          value={group}
                          onChange={(e) => G(e.target.value)}
                        >
                          <option value="">{tr("현재 인스턴스")}</option>
                          {[...new Set(app.map((x) => x.group))].map((g) => (
                            <option value={g} key={g}>
                              {g}{tr(" 그룹 전체")}</option>
                          ))}
                        </select>
                        <button
                          id="deploy"
                          disabled={busy || !targets.length}
                          className="ts-button"
                          onClick={() => cmd("deploy")}
                        >
                          {targets.length}{tr("대 배포 및 실행")}</button>
                      </div>
                      <p>{targets.map((x) => x.name).join(", ")}</p>
                      <details>
                        <summary>{tr("예약 배포")}</summary>
                        <p>{tr("브라우저 현지 시각 기준입니다. 예약 후 대상이나 설정이 바뀌면 실행이 차단됩니다.")}</p>
                        <label>{tr("실행 시각")}<input
                            type="datetime-local"
                            value={due}
                            onChange={(e) => when(e.target.value)}
                          />
                        </label>
                        <button
                          disabled={!due || busy || !targets.length}
                          onClick={() => cmd("deploy", true)}
                        >{tr("배포 예약")}</button>
                      </details>
                    </>
                  )}
                </article>
                <aside>
                  <h2>Node-RED · {d.transport || tr("연결 대기")}</h2>
                  {d.failure && <p role="alert">{tr(d.failure)}</p>}
                  <p>{tr("적용 파일 ")}{d.current == null ? "—" : "v" + d.current}{tr(" / 목표 v")}{d.versions.length} · {d.seen ? fmt(d.seen) : tr("수신 대기")}
                  </p>
                  {write && (
                    <div className="row">
                      {["start", "restart", "stop"].map((a, i) => (
                        <button
                          disabled={busy}
                          key={a}
                          data-action={a}
                          onClick={() => cmd(a)}
                        >
                          {tr(["시작", "재시작", "중지"][i])}
                        </button>
                      ))}
                    </div>
                  )}
                  <hr />
                  <h2>{tr("Node-RED 편집기")}</h2>
                  <p className="editor-note">{tr("편집기에서 Deploy하면 장치에 즉시 반영되고 팀 라이브러리에 스냅샷이 자동 저장됩니다. 콘솔 초안과 목표 버전은 유지됩니다.")}</p>
                  {d.editorSaveError && (
                    <p className="form-error" role="alert">{tr("편집기 배포 후 자동 저장에 실패했습니다. 장치에서 초안을 가져와 스냅샷을 저장하세요.")}</p>
                  )}
                  {editorSnapshot && (
                    <div className="editor-history">
                      <div>
                        <b>{tr("자동 저장 #")}{editorSnapshot.editorSequence}</b>
                        <small>
                          {fmt(editorSnapshot.time)} · {editorSnapshot.actor}
                        </small>
                      </div>
                      <button className="link" onClick={() => P("라이브러리")}>{tr("비교 및 복원")}</button>
                    </div>
                  )}
                  {write && (
                    <button
                      disabled={busy || !d.agent || !d.online}
                      onClick={toggleEditor}
                    >
                      {d.editing ? tr("개발 모드 종료") : tr("개발 모드 시작")}
                    </button>
                  )}
                  {!d.agent && <p>{tr("Rust Agent 연결이 필요합니다.")}</p>}
                  {d.editing && write && (
                    <EditorTools
                      {...{ d, draft, edit, ask, show, busy }}
                      open={openEditor}
                    />
                  )}
                  <hr />
                  <h2>{tr("배포 이력")}</h2>
                  <div id="history">
                    {d.versions
                      .map((v, i) => (
                        <div className="row" key={i}>
                          <small>{fmt(v.time)}</small>
                          <button
                            onClick={() => {
                              edit(pretty(v.flows));
                              setCheck(v.healthPath || "");
                              setProfile(v.profile || "");
                            }}
                          >
                            v{i + 1}{tr(" 불러오기")}</button>
                        </div>
                      ))
                      .reverse()}
                  </div>
                  <hr />
                  <details>
                    <summary>{tr("노드 구성 · ")}{latest.length}{tr("개")}</summary>
                    {[...new Set(latest.map((n) => n.type))].map((k) => (
                      <div key={k} className="row line">
                        {k}
                        <span>{latest.filter((n) => n.type === k).length}</span>
                      </div>
                    ))}
                  </details>
                  <hr />
                </aside>
              </section>
            )}
            {page === "라이브러리" && (
              <Compare
                key={d.id}
                d={d}
                snaps={data.library.filter((x) => x.team === scope)}
                load={(v) => {
                  edit(pretty(v.flows));
                  setCheck(v.healthPath || "");
                  setProfile(v.profile || "");
                  P("플로우");
                }}
              />
            )}
            {page === "라이브러리" && (
              <article className="pane">
                <h2>{tr("팀 스냅샷")}</h2>
                <p>{tr("현재 인스턴스의 초안으로 불러온 뒤 대상 그룹을 선택해 배포하세요.")}</p>
                {!data.library.some((x) => x.team === scope) && (
                  <Empty title={tr("저장된 스냅샷이 없습니다")}>{tr("플로우에서 저장한 구성이 여기에 표시됩니다.")}</Empty>
                )}
                {data.library
                  .filter((x) => x.team === scope)
                  .map((x) => (
                    <div className="row line" key={x.id}>
                      <span>
                        {x.name} · {x.app} / {x.source} · {fmt(x.time)} ·{" "}
                        {x.actor} {x.note && <small>{x.note}</small>}
                      </span>
                      <button
                        onClick={() => {
                          edit(pretty(x.flows));
                          setCheck(x.healthPath || "");
                          setProfile(x.profile || "");
                          P("플로우");
                        }}
                      >{tr("불러오기")}</button>
                      {write && (
                        <Restore key={d.id} v={x} {...{ d, run, busy, P }} />
                      )}
                    </div>
                  ))}
              </article>
            )}
            {page === "파이프라인" && (
              <Pipelines
                key={d.id}
                {...{ data, d, devices, app, run, write, busy }}
              />
            )}
            {page === "운영 로그" &&
              (canRegister ? (
                <LogView key={d.id} {...{ api, d, admin }} />
              ) : (
                <article>{tr("운영 로그는 운영자와 관리자만 조회할 수 있습니다.")}</article>
              ))}
            {page === "설정" && (
              <article className="pane">
                <form
                  key={d.id}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = Object.fromEntries(new FormData(e.currentTarget));
                    try {
                      f.env = JSON.parse(f.env);
                    } catch {
                      return warn(tr("환경변수 JSON을 확인하세요."));
                    }
                    run("settings", {
                      ...f,
                      expected: Number(f.expected),
                      id: d.id,
                    });
                  }}
                >
                  <input
                    type="hidden"
                    name="expected"
                    defaultValue={d.generation}
                  />
                  {["name", "app", "group"].map((k, i) => (
                    <label key={k}>
                      {tr(["이름", "애플리케이션", "그룹"][i])}
                      <input
                        name={k}
                        readOnly={!write}
                        required
                        defaultValue={d[k]}
                      />
                    </label>
                  ))}
                  {canRegister && (
                    <label>{tr("일반 환경변수 · FLOW_ 접두사 필수 · 비밀값 입력 금지")}<textarea
                        style={{ height: 130 }}
                        name="env"
                        defaultValue={pretty(d.env)}
                        readOnly={!write}
                      />
                    </label>
                  )}
                  {write && (
                    <button disabled={busy} className="ts-button">{tr("저장 및 적용")}</button>
                  )}
                </form>
                {admin && !d.hosted && (
                  <>
                    <hr />
                    <h2>{tr("Agent 업데이트 · ")}{d.agent || tr("연결 대기")}</h2>
                    {d.upgrade && (
                      <p>
                        {d.upgrade.from} → {d.upgrade.version} ·{" "}
                        {tr({
                          cancelled: "키 교체로 취소",
                          success: "완료",
                          rejected: "검증 또는 다운로드 실패",
                          checking: "기동 확인",
                          waiting: "재연결 대기",
                          rollback: "이전 버전 복원",
                          downloading: "다운로드 중",
                        }[d.upgrade.result || d.updateState]) ||
                          (d.upgrade.expires < Date.now()
                            ? tr("요청 만료")
                            : tr("전달 대기"))}
                      </p>
                    )}
                    {d.managedUpdates ? (
                      <form
                        className="row"
                        onSubmit={async (e) => {
                          e.preventDefault();
                          const version = new FormData(e.currentTarget).get(
                            "version",
                          );
                          if (
                            await ask(
                              tr("Agent 업데이트"),
                              tr("업데이트 중 서비스가 잠시 중단됩니다."),
                              tr("업데이트"),
                              false,
                              [
                                ["장치", d.name],
                                ["버전", version],
                              ],
                            )
                          )
                            run("agent-update", {
                              id: d.id,
                              version,
                              expected: d.generation,
                            });
                        }}
                      >
                        <label>{tr("서명된 릴리스 버전")}<input name="version" required placeholder="0.7.1" />
                        </label>
                        <button disabled={busy || !d.online || d.editing}>{tr("업데이트 요청")}</button>
                      </form>
                    ) : (
                      <p>{tr("원격 장치에 업데이트 서비스를 먼저 설치하세요.")}</p>
                    )}
                    <hr />
                    <button
                      onClick={async () =>
                        (await ask(
                          tr("장치 키 교체"),
                          d.name +
                            tr("의 기존 Agent를 먼저 종료하세요. 교체 후에는 기존 키로 연결할 수 없습니다."),
                          tr("키 교체"),
                          true,
                        )) &&
                        run("rotate", { id: d.id }, (r) => showKey(r.secret))
                      }
                    >{tr("장치 키 교체")}</button>
                    <details>
                      <summary>{tr("원격 장치 등록 해제")}</summary>
                      <p>{tr("먼저 장치에서 Agent를 종료하세요. 서버의 배포 이력과 측정값은 삭제되고 기존 키는 사용할 수 없게 됩니다. 장치 로컬 파일은 남습니다.")}</p>
                      <button
                        className="danger"
                        disabled={busy || d.online}
                        onClick={async () => {
                          if (
                            !(await ask(
                              tr("장치 등록 해제"),
                              tr("서버의 배포 이력과 측정값이 삭제되고 기존 키는 사용할 수 없게 됩니다. 장치의 로컬 파일은 유지됩니다."),
                              tr("등록 해제"),
                              true,
                              [],
                              d.name,
                            ))
                          )
                            return;
                          run(
                            "retire",
                            { id: d.id, name: d.name, expected: d.generation },
                            () => {
                              I("");
                              G("");
                              P("인스턴스");
                            },
                          );
                        }}
                      >
                        {d.online ? tr("Agent 종료 대기 중") : tr("등록 해제")}
                      </button>
                    </details>
                  </>
                )}
              </article>
            )}
          </>
        )}
        {modal && (
          <dialog
            ref={(el) => {
              if (el && !el.open) el.showModal();
            }}
            onCancel={(e) => {
              if (busy) e.preventDefault();
              else U(null);
            }}
          >
            {busy && <Progress>{tr(task)}{tr(" 요청 중")}</Progress>}
            {formError && (
              <div className="form-error" role="alert">
                {tr(formError)}
              </div>
            )}
            {modal === "password" || modal.passwordFor ? (
              <PasswordForm {...{ modal, busy, run, setError }} />
            ) : modal.value ? (
              <>
                <h2>{tr(modal.title)}</h2>
                <p>{tr(modal.note)}</p>
                <input
                  readOnly
                  id="cmd"
                  value={modal.value}
                  onFocus={(e) => e.target.select()}
                />
              </>
            ) : (
              <form id={modal} onSubmit={submit}>
                <h2>
                  {
                    tr({
                      account: "사용자 추가",
                      project: "프로젝트 생성",
                      register: "인스턴스 등록",
                      team: "새 팀",
                      invite: "접근 키 발급",
                      snapshot: "스냅샷 저장",
                    }[modal])
                  }
                </h2>
                <label>{tr("이름")}<input id="name" name="name" required maxLength={64} />
                </label>
                {modal === "snapshot" && (
                  <>
                    <label>{tr("메모")}<input name="note" maxLength={200} />
                    </label>
                    <label className="restore">
                      <input type="checkbox" name="includeEnv" />{tr("환경변수 포함 (팀에 공개)")}</label>
                  </>
                )}
                {modal === "register" && (
                  <>
                    <label>{tr("애플리케이션")}<input
                        name="app"
                        required
                        list="projects"
                        defaultValue={data.project || "기본 앱"}
                        readOnly={!!data.project}
                      />
                    </label>
                    <label>{tr("그룹")}<input name="group" required defaultValue="개발" />
                    </label>
                    {admin && (
                      <>
                        <label>
                          <input
                            type="checkbox"
                            style={{ width: "auto" }}
                            name="pendingApproval"
                          />{" "}{tr("원격 장치 첫 연결 시 관리자 승인 필요")}</label>
                        <label>{tr("호스팅 실행 방식")}<select name="runtime">
                            <option value="process">{tr("기본 프로세스 / 원격 장치")}</option>
                            <option value="docker">{tr("Docker · 네트워크 격리")}</option>
                          </select>
                        </label>
                        <label>{tr("Docker 리소스 한도")}<select name="size">
                            <option value="small">
                              Small · 0.5 CPU / 512 MiB
                            </option>
                            <option value="medium">
                              Medium · 1 CPU / 1 GiB
                            </option>
                            <option value="large">Large · 2 CPU / 2 GiB</option>
                          </select>
                        </label>
                      </>
                    )}
                    {admin && (
                      <label>{tr("로컬 호스팅 포트")}<input
                          type="number"
                          name="port"
                          min="1024"
                          max="65535"
                          placeholder={tr("원격 장치라면 비워 두세요")}
                        />
                      </label>
                    )}
                  </>
                )}
                <datalist id="projects">
                  {data.projects
                    .filter((p) => p.team === scope)
                    .map((p) => (
                      <option key={p.name}>{p.name}</option>
                    ))}
                </datalist>
                {modal === "account" && (
                  <>
                    <label>{tr("아이디")}<input required name="login" />
                    </label>
                    <label>{tr("비밀번호")}<input
                        name="password"
                        type="password"
                        minLength={12}
                        required
                        autoComplete="new-password"
                      />
                    </label>
                    <label>{tr("프로젝트")}<select name="project">
                        <option value="">{tr("팀 전체")}</option>
                        {data.projects
                          .filter((p) => p.team === scope)
                          .map((p) => (
                            <option key={p.name}>{p.name}</option>
                          ))}
                      </select>
                    </label>
                  </>
                )}
                {["account", "invite"].includes(modal) && (
                  <select name="role">
                    <option value="viewer">{tr("조회자")}</option>
                    <option value="operator">{tr("운영자 · 코드 실행 가능")}</option>
                  </select>
                )}
                <button disabled={busy} className="ts-button">{tr("확인")}</button>
              </form>
            )}
            <p />
            <button disabled={busy} id="close" onClick={() => U(null)}>{tr("닫기")}</button>
          </dialog>
        )}
      </main>
    </>
  );
}
function Pipelines({ data, d, devices, app, run, write, busy }) {
  const [stages, choose] = useState([]);
  const snaps = data.library.filter((s) => s.team === d.team);
  const groups = [...new Set(app.map((x) => x.group))];
  return (
    <>
      {data.role === "admin" && (
        <Waves {...{ data, d, app, run, busy, snaps, groups }} />
      )}
      <section>
        <article>
          <h2>{d.app}{tr(" · 단계별 배포")}</h2>
          {data.pipelines
            .filter((p) => p.team === d.team && p.app === d.app)
            .map((p) => (
              <PipelineRun
                key={p.id}
                memberId={data.memberId}
                role={data.role}
                now={data.serverTime}
                {...{ p, devices, run, busy, write, snaps, fmt }}
              />
            ))}
        </article>
        <aside>
          <h2>{tr("파이프라인 생성")}</h2>
          {groups.length < 2 || !snaps.length ? (
            <p>{tr("같은 앱에 그룹 두 개 이상과 팀 스냅샷 한 개가 필요합니다.")}</p>
          ) : (
            write && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  run(
                    "pipeline",
                    {
                      id: d.id,
                      stages,
                      ...Object.fromEntries(new FormData(e.currentTarget)),
                    },
                    () => choose([]),
                  );
                }}
              >
                <input name="name" placeholder={tr("파이프라인 이름")} required />
                <select name="snapshot" aria-label={tr("스냅샷")}>
                  {snaps.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} · {fmt(s.time)}
                    </option>
                  ))}
                </select>
                <label>{tr("단계 완료 후 최소 대기 시간(분)")}<input
                    type="number"
                    min="0"
                    max="1440"
                    name="waitMinutes"
                    defaultValue="0"
                    required
                  />
                </label>
                <label className="approval-choice">
                  {data.approvalTeams?.includes(d.team) ? <input type="checkbox" checked disabled /> : <input type="checkbox" name="protectedFinal" value="yes" />}{" "}{tr("운영 단계는 생성자 외 관리자가 승인")}</label>
                <small>{tr("첫 그룹은 개발, 마지막 그룹은 운영, 중간 그룹은 검증 단계입니다. 그룹을 배포 순서대로 선택하세요.")}</small>
                {stages.map((g, i) => (
                  <div key={g} className="row stage">
                    <b>
                      {i + 1}. {g} · {app.filter((x) => x.group === g).length}{tr("대")}</b>
                    <div>
                      <button
                        type="button"
                        aria-label={g + tr(" 위로")}
                        disabled={i === 0}
                        onClick={() => {
                          const a = [...stages];
                          a.splice(i - 1, 0, ...a.splice(i, 1));
                          choose(a);
                        }}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        aria-label={g + tr(" 아래로")}
                        disabled={i === stages.length - 1}
                        onClick={() => {
                          const a = [...stages];
                          a.splice(i + 1, 0, ...a.splice(i, 1));
                          choose(a);
                        }}
                      >
                        ↓
                      </button>
                    </div>
                  </div>
                ))}
                {groups.map((g) => (
                  <button
                    type="button"
                    key={g}
                    aria-pressed={stages.includes(g)}
                    onClick={() =>
                      choose(
                        stages.includes(g)
                          ? stages.filter((x) => x !== g)
                          : [...stages, g],
                      )
                    }
                  >
                    {stages.includes(g) ? stages.indexOf(g) + 1 + " · " : ""}
                    {g}
                  </button>
                ))}
                <button
                  className="ts-button"
                  disabled={busy || stages.length < 2}
                >{tr("생성")}</button>
              </form>
            )
          )}
        </aside>
      </section>
    </>
  );
}
async function mount() {
  let initialMessage = "",
    mfa = false;
  if (ticket) {
    try {
      const result = await api("exchange", { ticket });
      mfa = !!result.mfa;
      if (result.secret) sessionStorage.setItem("key", result.secret);
    } catch {
      initialMessage =
        "관리자 접속권이 만료되었거나 연결할 수 없습니다. npm run open을 다시 실행하세요.";
    }
  }
  createRoot(document.getElementById("root")).render(
    <ActionProvider>
      <App initialMessage={initialMessage} mfa={mfa} />
    </ActionProvider>,
  );
}
mount();
