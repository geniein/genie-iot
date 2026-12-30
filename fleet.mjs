import {Script} from "node:vm";
import {allowed,policy} from "./governance.mjs";
import { matchesGroup, sameTargets } from "./device-groups.mjs";
import fs from "node:fs";
import { issued, summary } from "./command-queue.mjs";
import { checkPath, live } from "./rollout.mjs";
import { randomBytes, createHash } from "node:crypto";
import bcrypt from "bcryptjs";
export const token = () => randomBytes(24).toString("hex");
export const hash = (x) => createHash("sha256").update(x).digest("hex");
function check(ok, message = "입력값을 확인하세요.", code = 400) {
  if (!ok) throw Object.assign(Error(message), { code });
}
function label(x) {
  check(typeof x === "string" && x.trim() && x.length <= 64);
  return x.trim();
}
export function validate(flows) {
  check(
    Array.isArray(flows) &&
      flows.some((n) => n?.type === "tab") &&
      flows.every(
        (n) =>
          typeof n?.id === "string" &&
          n.id &&
          typeof n.type === "string" &&
          n.type,
      ) &&
      new Set(flows.map((n) => n.id)).size === flows.length,
    "고유 ID와 type이 있는 전체 플로우 배열에 tab이 필요합니다.",
  );
  const ids = new Set(flows.map((n) => n.id));
  for (const n of flows) {
    if (n.wires != null)
      check(
        Array.isArray(n.wires) &&
          n.wires.every(
            (row) => Array.isArray(row) && row.every((id) => ids.has(id)),
          ),
        "연결 대상이 없거나 wires 형식이 잘못됐습니다 · " + n.id,
      );
    if (n.type.startsWith("subflow:"))
      check(ids.has(n.type.slice(8)), "서브플로우 정의가 없습니다 · " + n.id);
  }
}
export function preflight(flows,path=""){
  validate(flows)
  checkPath(path,flows)
  const routes=new Set()
  let functions=0
  const disabled=new Set(flows.filter(n=>n.type==="tab" && n.disabled).map(n=>n.id))
  for(const n of flows){
    if(n.d===true||disabled.has(n.z))continue
    if(n.type==="function"){
      for(const key of ["func","initialize","finalize"]){
        if(!n[key])continue
        check(typeof n[key]==="string","Function 내용 오류 · "+n.id)
        try { new Script("(async function(){\n"+n[key]+"\n})") }
        catch { check(false,"Function 문법 오류 · "+n.id+" · "+key) }
      }
      functions++
    }
    if(n.type==="http in" && typeof n.url==="string" && !n.url.includes("${")){
      const route=(n.method||"get")+" "+n.url
      check(!routes.has(route),"중복 HTTP 경로 · "+route)
      routes.add(route)
    }
  }
  return {functions,routes:routes.size,nodes:flows.length}
}
export function migrate(db) {
  db.users ??= [];
  db.audit ??= [];
  db.library ??= [];
  db.pipelines ??= [];
  db.teams ??= ["기본 팀"];
  for (const d of db.devices) {
    d.team ??= db.teams[0];
    d.app ??= "기본 앱";
    d.group ??= "개발";
    d.env ??= {};
  }
}
export function execute(
  db,
  user,
  route,
  input,
  reports,
  origin = {},
  orderedId,
) {
  const { id, name, action, flows, team } = input;
  check((route==="/command" && origin.pipeline) || allowed(db,user,route,input),"팀 운영자 정책에서 제한한 작업입니다.",403);
  const profile = input.profile || "";
  check(
    typeof profile === "string" && /^[a-zA-Z0-9_-]{0,48}$/.test(profile),
    "패키지 프로필 이름을 확인하세요.",
  );
  if (profile.startsWith("pkg-"))
    check(
      /^pkg-[a-f0-9]{40}$/.test(profile) &&
        fs.existsSync("agent/profiles/" + profile + "/review.json"),
      "중앙 승인 목록에 없는 패키지입니다.",
      409,
    );
  const admin = user.role === "admin";
  const visible = (d) =>
    admin ||
    (d.team === user.team && (!user.project || d.app === user.project));
  const devices = db.devices.filter(visible);
  const d = devices.find((x) => x.id === id);
  const requireDevice = () => {
    check(d, "장치를 찾을 수 없습니다.", 404);
    check(!d.disabled || route === "/retire", "사용 중지된 장치입니다.", 409);
    check(!d.migration?.active, "이관 작업 진행 중", 409);
    if (["/settings", "/editor"].includes(route))
      check(!d.deployLocked, "배포 잠금을 먼저 해제하세요.", 409);
    if (["/settings", "/editor", "/retire"].includes(route))
      check(
        !d.upgrade || d.upgrade.result || d.upgrade.expires <= Date.now(),
        "Agent 업데이트 중입니다.",
        409,
      );
    check(
      admin || !d.hostKey,
      "로컬 호스팅은 관리자만 변경할 수 있습니다.",
      403,
    );
  };
  const authorize = () => check(admin, "관리자 권한이 필요합니다.", 403);
  const audit = (target, event) =>
    db.audit.unshift({
      team: target.team,
      name: target.name,
      app: target.app,
      actor: user.name,
      event,
      time: Date.now(),
    });
  if (route === "/overview" || route === "/devices") {
    const viewer = user.role === "viewer";
    const hideEnv = ({ env, ...item }) => item;
    const list = devices.map(
      ({ key, editorHash, hostKey, commands, ...rest }) => {
        const report = reports.get(rest.id);
        return {
          ...(viewer
            ? { ...hideEnv(rest), versions: rest.versions.map(hideEnv) }
            : rest),
          commandSummary: admin ? summary(commands) : undefined,
          hosted: !!hostKey,
          editing: !!editorHash,
          ...report,
          ...(viewer || route === "/overview"
            ? { logs: undefined, live: undefined }
            : {}),
          online: Date.now() - report?.seen < 8000,
        };
      },
    );
    if (route === "/devices") return list;
    return {
      devices: list,
      ...(admin
        ? {
            backupEnabled: !!process.env.FLOW_BACKUP_KEY_FILE,
            pkiEnabled: !!process.env.FLOW_PKI_DIR,
            catalog: db.catalog.map(
              ({ flows, env, codeHash, configPayload, ...item }) => item,
            ),
            campaigns: db.campaigns,
            waves: db.waves || [],
          }
        : {}),
      account: !!user.login,
      memberId: user.id,
      jobs: db.jobs.filter(visible).map(({ request, ...job }) => job),
      name: user.name,
      project: user.project,
      projects: db.projects.filter(
        (p) =>
          admin ||
          (p.team === user.team && (!user.project || p.name === user.project)),
      ),
      teams: admin ? db.teams : [user.team],
      role: user.role,
      users: admin ? db.users.map(({ key, passwordHash, ...u }) => u) : [],
      approvalTeams: (admin ? db.teams : [user.team]).filter(t=>policy(db,t).approval),
      pipelines: db.pipelines.filter(visible).map(p=>policy(db,p.team).approval ? {...p,protectedFinal:true} : p),
      library: db.library.filter(visible).map((x) => (viewer ? hideEnv(x) : x)),
      audit: db.audit.filter(visible).slice(0, 150),
    };
  }
  check(user.role !== "viewer", "조회 전용 권한입니다.", 403);
  const inTeam = () =>
    check(
      db.teams.includes(team) && (admin || team === user.team),
      "팀 접근 권한이 없습니다.",
      403,
    );
  switch (route) {
    case "/device-groups": {
      authorize();
      inTeam();
      const rules = db.catalog.filter(
        (x) => x.kind === "device-group" && x.team === team,
      );
      const rule = rules.find((x) => x.id === id);
      if (action === "tags" || action === "create") {
        check(
          Array.isArray(input.tags) &&
            input.tags.length <= 20 &&
            input.tags.every(
              (t) =>
                typeof t === "string" && /^[\p{L}\p{N}._:-]{1,40}$/u.test(t),
            ),
          "태그는 최대 20개이며 문자, 숫자, 점, 밑줄, 콜론, 하이픈만 사용하세요.",
        );
        const tags = [...new Set(input.tags)].sort();
        if (action === "tags") {
          check(
            d?.team === team &&
              JSON.stringify(d.tags || []) === JSON.stringify(input.previous),
            "태그가 변경되었습니다. 다시 확인하세요.",
            409,
          );
          d.tags = tags;
          audit(d, "장치 태그 변경 · " + (tags.join(", ") || "없음"));
          return { ok: true };
        }
        const title = label(name);
        check(
          !rules.some((x) => x.name === title),
          "같은 이름의 동적 그룹이 있습니다.",
          409,
        );
        const app = input.app ? label(input.app) : "",
          group = input.group ? label(input.group) : "";
        check(
          app || group || tags.length,
          "앱, 그룹, 태그 중 조건을 하나 이상 지정하세요.",
        );
        const row = {
          id: token(),
          team,
          kind: "device-group",
          app,
          group,
          tags,
          name: title,
          created: Date.now(),
          actor: user.name,
        };
        db.catalog.unshift(row);
        audit(row, "동적 그룹 생성");
        return { id: row.id };
      }
      check(rule, "그룹을 찾을 수 없습니다.", 404);
      if (action === "delete") {
        db.catalog = db.catalog.filter((x) => x !== rule);
        audit(rule, "동적 그룹 삭제");
        return { ok: true };
      }
      check(
        ["start", "stop", "restart"].includes(action),
        "지원하지 않는 장치 명령입니다.",
      );
      const targets = devices.filter((x) => matchesGroup(x, rule));
      check(
        targets.length && sameTargets(targets, input.targets),
        "그룹 구성 또는 장치 상태가 변경되었습니다. 대상을 다시 확인하세요.",
        409,
      );
      check(
        targets.every(
          (x) => !x.transfer && !x.migration?.active && !x.deployLocked,
        ),
        "잠금 또는 전송 중인 장치를 확인하세요.",
        409,
      );
      const batch = token();
      for (const x of targets)
        execute(db, user, "/command", { id: x.id, action }, reports, { batch });
      audit(rule, "동적 그룹 " + action + " · " + targets.length + "대");
      return { count: targets.length, batch };
    }
    case "/team": {
      authorize();
      const team = label(name);
      check(!db.teams.includes(team), "이미 존재하는 팀입니다.");
      db.teams.push(team);
      audit({ name: team, team }, "팀 생성");
      break;
    }
    case "/project": {
      authorize();
      inTeam();
      const project = label(name);
      check(
        !db.projects.some((p) => p.team === team && p.name === project),
        "이미 존재하는 프로젝트입니다.",
      );
      db.projects.push({ team, name: project });
      audit({ team, name: project, app: project }, "프로젝트 생성");
      break;
    }
    case "/account": {
      authorize();
      inTeam();
      const login = label(input.login).toLowerCase();
      check(
        !db.users.some((x) => x.login === login),
        "사용 중인 아이디입니다.",
      );
      check(["viewer", "operator"].includes(input.role));
      check(
        !input.project ||
          db.projects.some((p) => p.team === team && p.name === input.project),
      );
      check(
        typeof input.password === "string" &&
          input.password.length >= 12 &&
          Buffer.byteLength(input.password) <= 72,
        "비밀번호는 12자 이상, 72바이트 이하여야 합니다.",
      );
      const u = {
        id: token(),
        name: label(name),
        team,
        role: input.role,
        login,
        project: input.project || null,
        passwordHash: bcrypt.hashSync(input.password, 11),
      };
      db.users.push(u);
      audit(u, "사용자 생성");
      break;
    }
    case "/invite": {
      authorize();
      inTeam();
      check(["operator", "viewer"].includes(input.role));
      const secret = token();
      const u = {
        id: token(),
        name: label(name),
        role: input.role,
        team,
        key: hash(secret),
      };
      db.users.push(u);
      audit(u, "접근 키 발급 · " + u.role);
      return { secret };
    }
    case "/revoke": {
      authorize();
      const u = db.users.find((x) => x.id === id);
      check(
        u && u.role !== "admin",
        "최초 관리자 계정은 삭제할 수 없습니다.",
        403,
      );
      db.users = db.users.filter((x) => x !== u);
      audit(u, "접근 키 폐기");
      break;
    }
    case "/register": {
      const target = team ?? user.team ?? db.teams[0];
      check(
        db.teams.includes(target) && (admin || target === user.team),
        "팀 접근 권한이 없습니다.",
        403,
      );
      const secret = token();
      check(
        !user.project || user.project === input.app,
        "프로젝트 권한이 없습니다.",
        403,
      );
      const device = {
        id: token(),
        name: label(name),
        team: target,
        app: label(input.app ?? "기본 앱"),
        group: label(input.group ?? "개발"),
        env: {},
        key: hash(secret),
        ...(input.pendingApproval === true ? { pendingApproval: true } : {}),
        generation: 1,
        running: true,
        versions: [],
      };
      if (device.pendingApproval) {
        authorize();
        check(input.port === undefined, "승인은 원격 장치 전용입니다.");
      }
      const runtime = input.runtime ?? "process";
      check(["process", "docker"].includes(runtime), "실행 방식을 확인하세요.");
      if (runtime === "docker") {
        authorize();
        check(
          input.port !== undefined,
          "Docker 호스팅 포트가 필요합니다. 원격 장치는 현장에서 실행 방식을 설정하세요.",
        );
        const size = input.size ?? "small";
        check(
          ["small", "medium", "large"].includes(size),
          "리소스 사양을 확인하세요.",
        );
        device.driver = runtime;
        device.size = size;
      }
      if (input.port !== undefined) {
        authorize();
        check(
          Number.isInteger(input.port) &&
            input.port >= 1024 &&
            input.port <= 65535 &&
            !db.devices.some((x) => x.port === input.port),
          "호스팅 포트를 확인하세요.",
        );
        device.port = input.port;
        device.hostKey = secret;
      }
      db.devices.push(device);
      audit(device, "인스턴스 등록");
      return { id: device.id, secret: device.port ? undefined : secret };
    }
    case "/approve-device": {
      authorize();
      requireDevice();
      const r = reports.get(id);
      check(
        d.pendingApproval &&
          input.expected === d.generation &&
          r?.agent &&
          Date.now() - r.seen < 8000,
        "승인 대기 중인 Agent 연결을 확인하세요.",
        409,
      );
      d.pendingApproval = false;
      d.generation++;
      audit(d, "원격 장치 승인 · " + (r.hostName || r.agent));
      return { ok: true };
    }
    case "/retire": {
      check(!d?.transfer, "데이터 전송 중입니다.", 409);
      authorize();
      requireDevice();
      check(!d.hostKey, "로컬 호스팅은 이 작업을 지원하지 않습니다.", 409);
      check(
        input.name === d.name && input.expected === d.generation,
        "장치 이름이나 버전이 다릅니다.",
        409,
      );
      check(
        !(Date.now() - reports.get(id)?.seen < 8000),
        "장치에서 Agent를 먼저 종료하세요.",
        409,
      );
      check(
        !db.jobs.some(
          (j) =>
            j.status === "pending" && Object.hasOwn(j.request.expected, id),
        ),
        "먼저 배포 예약을 취소하세요.",
        409,
      );
      check(
        !db.pipelines.some(
          (p) =>
            !p.cancelled &&
            !p.completed &&
            p.steps.some((s) => s.ids.includes(id)),
        ),
        "진행 중인 파이프라인에 포함된 장치입니다.",
        409,
      );
      db.devices = db.devices.filter((x) => x.id !== id);
      audit(d, "원격 장치 등록 해제");
      break;
    }
    case "/rotate": {
      authorize();
      requireDevice();
      check(!d.port);
      const secret = token();
      d.key = hash(secret);
      if (d.upgrade && !d.upgrade.result)
        d.upgrade = { ...d.upgrade, result: "cancelled", finished: Date.now() };
      reports.delete(id);
      audit(d, "장치 키 교체");
      return { secret };
    }
    case "/settings": {
      requireDevice();
      check(
        input.expected == null || input.expected === d.generation,
        "설정이 변경됐습니다. 다시 열어주세요.",
        409,
      );
      const env = input.env;
      check(
        env &&
          typeof env === "object" &&
          !Array.isArray(env) &&
          Object.entries(env).every(
            ([k, v]) =>
              /^FLOW_[A-Z0-9_]+$/.test(k) &&
              typeof v === "string" &&
              v.length <= 2048,
          ),
        "환경변수는 FLOW_로 시작하는 대문자 키와 문자열 값으로 입력하세요.",
      );
      d.env = env;
      d.name = label(name);
      check(
        !user.project || user.project === input.app,
        "프로젝트 권한이 없습니다.",
        403,
      );
      d.app = label(input.app);
      d.group = label(input.group);
      d.generation++;
      audit(d, "설정 변경");
      break;
    }
    case "/editor": {
      requireDevice();
      const password = input.enabled ? token().slice(0, 24) : null;
      check(!d.pendingApproval, "장치 승인이 필요합니다.", 409);
      d.editorHash = password ? bcrypt.hashSync(password, 10) : null;
      d.running = true;
      d.generation++;
      audit(d, password ? "개발 모드 활성화" : "개발 모드 종료");
      return { password };
    }
    case "/snapshot": {
      requireDevice();
      validate(flows);
      const healthPath = input.healthPath ?? "";
      checkPath(healthPath, flows);
      check(
        typeof (input.note ?? "") === "string" &&
          (input.note || "").length <= 500,
        "메모는 최대 500자입니다.",
      );
      if (input.expected != null)
        check(
          input.expected === d.generation,
          "장치 설정이 변경됐습니다.",
          409,
        );
      const snap = {
        id: token(),
        name: label(name),
        team: d.team,
        app: d.app,
        source: d.name,
        sourceId: d.id,
        actor: user.name,
        note: input.note?.trim() || "",
        profile,
        healthPath,
        flows,
        time: Date.now(),
        ...(input.includeEnv === true ? { env: { ...d.env } } : {}),
      };
      db.library.unshift(snap);
      audit(d, "스냅샷 저장 · " + snap.name);
      return { id: snap.id };
    }
    case "/restore": {
      requireDevice();
      check(
        input.expected === d.generation,
        "장치 설정 또는 버전이 변경됐습니다.",
        409,
      );
      const snapshot = input.snapshot;
      const source = snapshot
        ? db.library.find(
            (x) => x.id === snapshot && x.team === d.team && visible(x),
          )
        : Number.isInteger(input.version) && input.version > 0
          ? d.versions[input.version - 1]
          : null;
      check(source, "복원할 버전이나 스냅샷이 없습니다.", 404);
      if (input.restoreEnv === true) {
        check(source.env, "저장된 환경변수가 없습니다.");
        d.env = { ...source.env };
      }
      const origin = snapshot
        ? { snapshot, source: source.name }
        : { restored: input.version, source: "v" + input.version };
      const result = execute(
        db,
        user,
        "/command",
        {
          id: d.id,
          action: "deploy",
          flows: source.flows,
          profile: source.profile,
          healthPath: source.healthPath,
        },
        reports,
        origin,
      );
      audit(
        d,
        "복원 요청 · " +
          origin.source +
          (input.restoreEnv === true ? " · 환경변수 교체" : ""),
      );
      return result;
    }
    case "/pipeline": {
      requireDevice();
      const snap = db.library.find(
        (x) => x.id === input.snapshot && x.team === d.team && visible(x),
      );
      check(snap, "스냅샷을 확인하세요.");
      const stages = input.stages;
      check(
        Array.isArray(stages) &&
          stages.length >= 2 &&
          new Set(stages).size === stages.length,
        "서로 다른 그룹이 두 개 이상 필요합니다.",
      );
      const waitMinutes = Number(input.waitMinutes ?? 0);
      check(
        Number.isInteger(waitMinutes) &&
          waitMinutes >= 0 &&
          waitMinutes <= 1440,
        "대기 시간은 0~1440분으로 입력하세요.",
      );
      check(
        [undefined, false, true, "yes"].includes(input.protectedFinal),
        "운영 승인 설정을 확인하세요.",
      );
      const steps = stages.map((group) => {
        const targets = devices.filter(
          (x) =>
            !x.disabled &&
            !x.pendingApproval &&
            x.team === d.team &&
            x.app === d.app &&
            x.group === group,
        );
        check(targets.length, "빈 그룹입니다.");
        check(
          admin || targets.every((x) => !x.hostKey),
          "호스팅 인스턴스는 관리자만 배포할 수 있습니다.",
          403,
        );
        return {
          group,
          ids: targets.map((x) => x.id),
          expected: Object.fromEntries(
            targets.map((t) => [t.id, t.generation]),
          ),
        };
      });
      const pipe = {
        id: token(),
        name: label(name),
        team: d.team,
        app: d.app,
        snapshot: snap.id,
        creator: user.id || "bootstrap",
        protectedFinal: !!input.protectedFinal || !!policy(db,d.team).approval,
        waitMinutes,
        steps,
        index: 0,
        created: Date.now(),
        actor: user.name,
      };
      db.pipelines.unshift(pipe);
      audit(pipe, "파이프라인 생성");
      return { id: pipe.id };
    }
    case "/abort-pipeline":
    case "/retry-stage":
    case "/promote": {
      const pipe = db.pipelines.find((x) => x.id === id && visible(x));
      check(
        pipe &&
          !pipe.cancelled &&
          !pipe.completed &&
          pipe.index === input.index,
        "진행 단계가 변경됐거나 종료되었습니다.",
        409,
      );
      const retry = route === "/retry-stage";
      if (route === "/abort-pipeline") {
        check(
          admin ||
            !pipe.steps.some((s) =>
              s.ids.some((k) => devices.find((t) => t.id === k)?.hostKey),
            ),
          "관리자만 중단할 수 있습니다.",
          403,
        );
        pipe.cancelled = Date.now();
        pipe.cancelledBy = user.name;
        audit(pipe, "파이프라인 중단");
        break;
      }
      const index = pipe.index - (retry ? 1 : 0);
      const step = pipe.steps[index];
      check(step, "단계를 찾을 수 없습니다.", 409);
      if ((pipe.protectedFinal || policy(db,pipe.team).approval) && index === pipe.steps.length - 1)
        check(
          admin && (user.id || "bootstrap") !== pipe.creator,
          "운영 단계는 파이프라인 생성자가 아닌 관리자가 승인해야 합니다.",
          403,
        );
      for (const prev of pipe.steps.slice(0, index)) {
        if (pipe.waitMinutes)
          check(
            prev.completed &&
              Date.now() >= prev.completed + pipe.waitMinutes * 60000,
            "이전 단계 완료 후 최소 대기 시간이 지나지 않았습니다.",
            409,
          );
        check(
          prev.results?.length === prev.ids.length &&
            prev.results.every((x) => {
              const target = devices.find((t) => t.id === x.id);
              return live(target, reports.get(x.id), x.version, x.generation);
            }),
          "이전 단계의 모든 인스턴스가 해당 버전으로 실행 중이어야 합니다.",
          409,
        );
      }
      const targets = devices.filter(
        (x) =>
          !x.disabled &&
          !x.pendingApproval &&
          x.team === pipe.team &&
          x.app === pipe.app &&
          x.group === step.group,
      );
      check(
        JSON.stringify(step.ids) === JSON.stringify(targets.map((t) => t.id)),
        "그룹 구성이 변경되었습니다. 새 파이프라인을 생성하세요.",
        409,
      );
      const snap = db.library.find((x) => x.id === pipe.snapshot && visible(x));
      check(snap, "스냅샷 접근 권한이 없습니다.", 403);
      const batch = token();
      const provenance = {
        pipeline: pipe.id,
        stage: index,
        source: pipe.name,
        snapshot: snap.id,
        batch,
      };
      const base = {
        action: "deploy",
        flows: snap.flows,
        profile: snap.profile,
        healthPath: snap.healthPath,
      };
      let selected = targets;
      if (retry) {
        check(
          step.attempts?.length === input.attempt,
          "다른 요청이 먼저 처리됐습니다.",
          409,
        );
        selected = targets.filter((t) => {
          const prior = step.results.find((x) => x.id === t.id);
          check(
            prior && t.generation === prior.generation,
            "배포 이후 장치에 다른 명령이 실행됐습니다.",
            409,
          );
          return ["failed", "rollback"].includes(
            t.versions[prior.version - 1]?.outcome,
          );
        });
        check(selected.length, "다시 시도할 실패 장치가 없습니다.", 409);
        for (const t of selected)
          execute(
            db,
            user,
            "/command",
            { ...base, id: t.id },
            reports,
            provenance,
          );
      } else {
        execute(
          db,
          user,
          "/command",
          {
            ...base,
            id: targets[0].id,
            group: step.group,
            ids: step.ids,
            expected: step.expected,
          },
          reports,
          provenance,
        );
        pipe.index++;
      }
      const results = selected.map((x) => ({
        id: x.id,
        version: x.versions.length,
        generation: x.generation,
      }));
      step.results = targets.map(
        (t) =>
          results.find((x) => x.id === t.id) ||
          step.results.find((x) => x.id === t.id),
      );
      step.attempts ??= [];
      step.attempts.push({
        time: Date.now(),
        actor: user.name,
        batch,
        results,
      });
      audit(
        pipe,
        (retry ? "실패 장치 재시도 · " : "단계 승인 · ") +
          step.group +
          " · " +
          selected.length +
          "대",
      );
      return { batch, count: results.length };
    }
    case "/agent-update": {
      authorize();
      requireDevice();
      const r = reports.get(id);
      const v = input.version;
      const semver = (x) =>
        typeof x === "string" &&
        /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(x);
      check(
        !d.hostKey && r?.managedUpdates && Date.now() - r.seen < 8000,
        "업데이트 서비스가 연결된 원격 Agent가 필요합니다.",
        409,
      );
      check(
        semver(v) &&
          semver(r.agent) &&
          v.localeCompare(r.agent, "en", { numeric: true }) > 0,
        "현재보다 높은 정식 버전을 입력하세요.",
      );
      check(
        !d.editorHash &&
          !r.failure &&
          !r.stateError &&
          r.applied === d.generation &&
          input.expected === d.generation &&
          (!d.running || r.status === "실행 중"),
        "편집을 종료하고 현재 작업과 장치 상태를 확인하세요.",
        409,
      );
      check(
        !d.upgrade || d.upgrade.result || d.upgrade.expires <= Date.now(),
        "이미 업데이트가 진행 중입니다.",
        409,
      );
      d.upgrade = {
        id: token(),
        version: v,
        from: r.agent,
        actor: user.name,
        expires: Date.now() + 3600000,
      };
      audit(d, "Agent 업데이트 요청 · " + r.agent + " → " + v);
      return { id: d.upgrade.id };
    }
    case "/command": {
      requireDevice();
      if (input.cloneFrom || input.cutoverTo) {
        authorize();
        const copying = !!input.cloneFrom;
        const peer = devices.find(
          (x) => x.id === (input.cloneFrom || input.cutoverTo),
        );
        check(
          peer &&
            peer !== d &&
            d.team === peer.team &&
            !input.group &&
            !peer.disabled &&
            !peer.migration?.active &&
            !peer.pendingApproval &&
            !d.pendingApproval,
          "같은 팀의 서로 다른 승인 장치를 선택하세요.",
          409,
        );
        check(
          input.expected?.[d.id] === d.generation &&
            input.expected?.[peer.id] === peer.generation,
          "인스턴스가 변경되었습니다. 다시 비교하세요.",
          409,
        );
        if (copying) {
          const n = input.version,
            v = peer.versions[n - 1];
          check(
            action === "deploy" && !input.cutoverTo && Number.isInteger(n) && v,
            "복제할 버전을 확인하세요.",
          );
          const before = reports.get(id)?.current || d.versions.length;
          const result = execute(
            db,
            user,
            route,
            {
              id,
              action,
              flows: structuredClone(v.flows),
              profile: v.profile,
              healthPath: v.healthPath,
            },
            reports,
            {
              clone: {
                id: peer.id,
                version: n,
                generation: peer.generation,
                before,
              },
              source: peer.name + " v" + n,
            },
            orderedId,
          );
          audit(
            d,
            "플로우 복제 · " +
              peer.name +
              " v" +
              n +
              " → v" +
              d.versions.length,
          );
          return result;
        }
        const v = peer.versions.at(-1),
          copy = v?.clone;
        check(
          action === "stop" &&
            copy?.id === id &&
            copy.generation === d.generation &&
            copy.version === reports.get(id)?.current &&
            d.running &&
            peer.running &&
            !d.deployLocked &&
            live(d, reports.get(id), copy.version, d.generation) &&
            live(
              peer,
              reports.get(peer.id),
              peer.versions.length,
              v.generation,
            ),
          "원본과 대상의 최신 실행 및 상태 검사 결과를 확인하세요.",
          409,
        );
        const result = execute(
          db,
          user,
          route,
          { id, action: "stop" },
          reports,
          {},
          orderedId,
        );
        audit(
          d,
          "플로우 이전 · " + peer.name + " 정상 실행 확인 후 원본 중지 요청",
        );
        return result;
      }
      check(["deploy", "stop", "start", "restart"].includes(action));
      const healthPath = input.healthPath ?? "";
      if (action === "deploy") {
        preflight(flows,healthPath);
      }
      const batch = origin.batch || token();
      const targets = input.group
        ? devices.filter(
            (x) =>
              !x.disabled &&
              !x.pendingApproval &&
              x.team === d.team &&
              x.app === d.app &&
              x.group === input.group,
          )
        : [d];
      check(targets.length, "대상 그룹이 없습니다.");
      if (action === "deploy") {
        for (const x of targets) {
          check(!x.deployLocked, x.name + " · 배포 잠금 상태입니다.", 409);
          const r = reports?.get?.(x.id);
          if (
            x.reserveMiB &&
            r &&
            Date.now() - r.seen < 8000 &&
            Number.isFinite(r.availableBytes)
          )
            check(
              r.availableBytes >= x.reserveMiB * 1048576,
              x.name + " · 최소 디스크 여유 공간 미달",
              409,
            );
        }
      }
      if (input.group)
        check(
          JSON.stringify(input.ids) ===
            JSON.stringify(targets.map((x) => x.id)),
          "그룹 구성이 변경됐습니다. 대상을 다시 확인하세요.",
          409,
        );
      check(
        admin || targets.every((x) => !x.hostKey),
        "호스팅 인스턴스가 포함돼 있습니다.",
        403,
      );
      if (input.expected)
        check(
          [d, ...targets].every((x) => input.expected[x.id] === x.generation),
          "장치 설정 또는 버전이 변경됐습니다. 최신 상태에서 다시 확인하세요.",
          409,
        );
      for (const target of targets) {
        check(!target.disabled, "사용 중지된 장치입니다.", 409);
        check(!target.migration?.active, "이관 작업 진행 중", 409);
        check(
          !target.upgrade ||
            target.upgrade.result ||
            target.upgrade.expires <= Date.now(),
          "Agent 업데이트 중입니다.",
          409,
        );
        if (action === "deploy")
          target.versions.push({
            ...origin,
            batch,
            healthPath,
            env: { ...target.env },
            generation: target.generation + 1,
            previousVersion:
              reports?.get?.(target.id)?.current || target.versions.length,
            outcome: "pending",
            flows,
            profile,
            time: Date.now(),
            actor: user.name,
          });
        target.running = action !== "stop";
        target.generation++;
        issued(target, action, batch, user.name, orderedId);
        audit(
          target,
          action === "deploy" ? "배포 v" + target.versions.length : action,
        );
      }
      return { count: targets.length, batch };
    }
    default:
      check(false, "지원하지 않는 요청입니다.", 404);
  }
  return { ok: true };
}
