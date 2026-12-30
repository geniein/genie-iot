import fs from "node:fs/promises";

export async function dataStatus(env = process.env) {
  if (!env.FLOW_DATA_KEY_FILE) return { state: "disabled" };
  const port = Number(env.FLOW_DATA_PORT || 3500);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { state: "config" };
  let key;
  try {
    key = (await fs.readFile(env.FLOW_DATA_KEY_FILE, "utf8")).trim();
    if (!/^[a-f0-9]{64}$/.test(key)) return { state: "config" };
  } catch {
    return { state: "config" };
  }
  try {
    const response = await fetch("http://127.0.0.1:" + port + "/internal/v1/status", {
      headers: { Authorization: "Bearer " + key },
      redirect: "error",
      signal: AbortSignal.timeout(1200),
    });
    if (response.status === 401) return { state: "auth" };
    if (!response.ok) return { state: "offline" };
    const { service, version, java, stats, mqtt } = await response.json();
    const { tags, capacity, updated, ignored, lastReceived } = stats;
    if (service !== "flow-data-platform" || version !== 1 ||
        ![java, tags, capacity, updated, ignored, lastReceived].every(n => Number.isSafeInteger(n) && n >= 0))
      return { state: "incompatible" };
    return { state: "online", mqtt:mqtt?.state, java, tags, capacity, updated, ignored, lastReceived };
  } catch {
    return { state: "offline" };
  }
}

export async function industrialModel(input, endpoint="models") {
  const port = Number(process.env.FLOW_DATA_PORT || 3500);
  const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !process.env.FLOW_DATA_KEY_FILE)
    fail(503, "산업 데이터 서버의 포트와 서비스 키를 설정하세요.");
  let res;
  try {
    const key = (await fs.readFile(process.env.FLOW_DATA_KEY_FILE, "utf8")).trim();
    if (!/^[a-f0-9]{64}$/.test(key)) throw Error();
    res = await fetch("http://127.0.0.1:" + port + "/internal/v1/"+endpoint, {
      method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify(input), redirect: "error", signal: AbortSignal.timeout(8000),
    });
  } catch { fail(503, "Java 데이터 서버와 서비스 키를 확인하세요."); }
  if (!res.ok) {
    if(endpoint==="usage")fail(res.status,res.status===409?"단가가 변경되었습니다. 새로고침하세요.":"사용량 조회에 실패했습니다. 데이터 서버와 적용 월을 확인하세요.");
    const errors = {
      400: new Map([
        ["unsMove","같은 경로의 설비·폴더와 중복되거나 순환하는 위치입니다. 이름과 위치를 확인하세요."],
        ["unsCreate","설비 이름, 템플릿 또는 같은 위치의 중복 경로를 확인하세요."],
        ["unsFolder","폴더 경로가 중복되거나 잘못되었습니다. 각 이름을 /로 구분하세요."],
        ["unsRemoveFolder","빈 폴더만 삭제할 수 있습니다."],
        ["unsBind","활성 수집원과 미연결 속성을 선택하세요."],
        ["boardSave","제목, 위젯 범위와 연결된 설비 속성을 확인하세요."],
        ["boardPublish","변경된 설비 연결을 확인하고 편집본을 다시 저장하세요."],
        ["autoBind","수신 태그와 속성 연결이 변경되었습니다. 다시 탐색하세요."],
        ["remote","원격 서비스 이름, 소스 활성 상태, 숫자 인수와 요청 UUID를 확인하세요."],
        ["discover","설비와 활성 데이터 소스를 선택하세요."],
        ["link","관계 중복, 상위 설비 중복, 자기 참조 또는 순환 여부를 확인하세요."],
        ["restore","발생 중인 알람, 데이터 소스 변경 및 버전 호환성을 확인하세요."],
        ["template","상위 템플릿과 모듈을 포함해 중복 없는 속성 1~100개가 필요합니다. 템플릿 이름도 확인하세요."],
        ["invoke","서비스 이름과 비교 기준을 확인하세요. 정상 측정값만 호출할 수 있습니다."],
        ["migrate","기존 속성 이름, 형식과 단위를 유지하는 다른 템플릿을 선택하세요."],
        ["service","서비스 이름과 속성을 확인하세요. 비교 연산에는 숫자 속성이 필요합니다."],
      ]).get(input.action) ?? (["formula","editFormula"].includes(input.action)
        ? "계산 속성명과 수식을 확인하세요. 등록한 입력 문자를 모두 사용하고, 기존 속성과 다른 이름을 선택하세요."
        : "중복 이름, 속성 형식, 연결된 항목과 계산식 참조를 확인하세요."),
      403: "해당 설비 또는 작업에 대한 권한이 없습니다.",
      409: input.action==="remote"?"모델 버전 또는 요청 ID가 충돌합니다. 호출 이력을 확인하세요.":"다른 관리자가 설정을 변경했습니다. 새로고침 후 다시 시도하세요.",
      507: "로컬 대기열을 기록할 수 없습니다. 디스크 상태를 확인하세요.",
      413: "요청 크기가 256 KiB를 초과했습니다.",
      503: "산업 데이터 서버에서 PostgreSQL 연결을 설정하세요.",
    };
    fail(errors[res.status] ? res.status : 502, errors[res.status] || "데이터 서버 요청에 실패했습니다.");
  }
  return res.json();
}

// A deployed configuration is a candidate, not proof of the publisher's identity.
export function pathDevices(devices,reports,team,source,now=Date.now()){
  const matches=[];
  for(const d of devices){
    if(d.team!==team) continue;
    const flow=d.versions?.at(-1)?.flows;
    if(!Array.isArray(flow)) continue;
    const disabled=new Set(flow.filter(n=>n?.type==="tab" && n.disabled).map(n=>n.id));
    if(!flow.some(n=>["flow tag out","flow uns out"].includes(n?.type) && !n.d && !disabled.has(n.z) && n.source===source)) continue;
    const r=reports.get(d.id);
    const online=!!r?.seen && now-r.seen<8000;
    const applied=online && r.current===d.versions.length && r.applied===d.generation;
    matches.push({name:d.name,seen:r?.seen||0,online,applied,
      running:applied && !!d.running && r.status==="실행 중",editorChanged:!!d.editorHash});
  }
  return matches;
}

// Only the authenticated runtime endpoint may return this object. Never add it to sync or flow JSON.
export function edgeProfile(config,team,model,paths){
  const {source,url,ca,password,read}=config;
  const address=new URL(url);
  if(config.team!==team || !model.sources.some(s=>s.id===source && s.enabled) ||
      !["mqtts:","mqtt:"].includes(address.protocol) || address.username || address.password ||
      (address.protocol==="mqtt:" && address.hostname!=="127.0.0.1") ||
      address.search || address.hash || (address.pathname && address.pathname!=="/") ||
      typeof password!=="string" || !password || (ca!=null && typeof ca!=="string"))throw Error("invalid edge profile");
  const assets=new Map(model.assets.map(a=>[a.name,a]));
  const list=[];
  for(const b of [...model.bindings,...model.formulas]){
    const tag=b.source===source && /^UNS\.[a-f0-9-]{36}$/.test(b.tag)?b.tag:null;
    if(!tag && read!==true)continue;
    const path=paths[b.asset]+"/"+b.property;
    list.push({uid:assets.get(b.asset).uid,property:b.property,path,tag,
      topic:read===true?"uns/v1/"+team+"/"+path:null});
  }
  return {team,source,url,ca,password,paths:list};
}
