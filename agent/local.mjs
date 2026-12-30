import http from "node:http";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { X509Certificate, randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
const [, , port, root, renewed] = process.argv;
const host = "127.0.0.1:" + port;
let latest = {},
  received = 0;
const lines = createInterface({ input: process.stdin });
lines.on("line", (s) => {
  try {
    latest = JSON.parse(s);
    received = Date.now();
  } catch {}
});
function check(port, address = "127.0.0.1") {
  return new Promise((resolve) => {
    if (!Number.isInteger(port) || port <= 0 || port > 65535)
      return resolve(false);
    const socket = net.connect({ host: address, port });
    const end = (v) => {
      socket.destroy();
      resolve(v);
    };
    socket.setTimeout(700, () => end(false));
    socket.once("connect", () => end(true)).once("error", () => end(false));
  });
}
let lastProbe = 0,
  probes = [];
const samples = [],
  appEvents = [];
let previous = new Map();
function readApps() {
  try {
    const file = path.join(root, "app-status.json");
    const data = JSON.parse(fs.readFileSync(file));
    return data.rows
      .slice(0, 8)
      .map(({ name, version, status, percent, paused, retries }) => ({
        name,
        version,
        percent: Number.isFinite(percent) ? percent : null,
        paused: paused === true,
        retries: Number(retries) || 0,
        status: Date.now() - data.at > 45000 ? "unknown" : status,
      }));
  } catch {
    return [];
  }
}
function trackApps() {
  const apps = readApps();
  for (const app of apps) {
    const last = previous.get(app.name);
    if (
      last?.status !== app.status ||
      last?.version !== app.version ||
      last?.retries !== app.retries
    ) {
      appEvents.unshift({
        time: Date.now(),
        name: app.name,
        version: app.version,
        status: app.status,
        retries: app.retries,
      });
      if (appEvents.length > 64) appEvents.pop();
    }
  }
  previous = new Map(apps.map((a) => [a.name, a]));
}

lines.on("line", () => {
  const r = latest;
  trackApps();
  samples.push([
    received,
    r.cpu,
    r.total ? (100 * r.memory) / r.total : null,
    r.disk,
  ]);
  while (samples.length > 300 || samples[0]?.[0] < Date.now() - 300000)
    samples.shift();
});
async function snapshot() {
  const r = latest;
  let certificate = null,
    apps = [];
  try {
    certificate = new X509Certificate(
      fs.readFileSync(
        fs.existsSync(renewed) ? renewed : process.env.DEVICE_CERT,
      ),
    ).validToDate.getTime();
  } catch {}
  apps = readApps();
  if (Date.now() - lastProbe >= 15000 && process.env.MQTT_HOST) {
    lastProbe = Date.now();
    probes = await Promise.all(
      [
        ["MQTT TLS", Number(process.env.MQTT_TLS_PORT || 8883)],
        ["HTTPS", Number(process.env.EDITOR_TLS_PORT || 9443)],
      ].map(async ([name, port]) => ({
        name,
        port,
        reachable: await check(port, process.env.MQTT_HOST),
      })),
    );
  }
  const stale = Date.now() - received > 12000;
  return {
    ...r,
    probes,
    appEvents,
    samples,
    received,
    connected: !!r.connected && !stale,
    stale,
    server: process.env.MQTT_HOST || "127.0.0.1",
    certificate,
    apps,
    listening: await check(r.port),
  };
}
const server = http.createServer(async (req, res) => {
  const nonce = randomBytes(16).toString("hex");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; connect-src 'self'; frame-ancestors 'none'; style-src 'unsafe-inline'; script-src 'nonce-" +
      nonce +
      "'",
  );
  if (
    req.headers.host !== host ||
    req.method !== "GET" ||
    (req.headers.origin && req.headers.origin !== "http://" + host) ||
    (["cross-site", "same-site"].includes(req.headers["sec-fetch-site"]) &&
      req.headers["sec-fetch-mode"] !== "navigate")
  ) {
    res.writeHead(403);
    return res.end();
  }
  if (req.url === "/status" || req.url === "/diagnostics.json") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    if (req.url === "/diagnostics.json")
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="flow-agent-diagnostics.json"',
      );
    return res.end(JSON.stringify(await snapshot(), null, 2));
  }
  if (req.url !== "/") {
    res.writeHead(404);
    return res.end();
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Flow Device Agent</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f1f5f8;color:#142f42;font:15px/1.55 system-ui,sans-serif}main,header div{max-width:1060px;margin:auto;padding:20px}header{background:#102736;color:white}header div,.row{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}header b{font-size:19px}header span{color:#81dfd0}h1{margin:0;font-size:28px}h2{font-size:17px;margin:0 0 12px}section{background:white;border:1px solid #dce5ec;border-radius:14px;padding:21px;min-width:0}section .row{border-top:1px solid #8293a833;padding:11px 0}small{color:#647b8d}a{color:white;background:#08786b;border-radius:8px;padding:10px 14px;text-decoration:none}.grid{display:grid;gap:16px;grid-template-columns:repeat(3,1fr);margin:18px 0}.grid strong{font-size:24px;display:block}progress{width:100%;height:10px;accent-color:#098578}#status{padding:5px 14px;border-radius:22px;background:#fff0d2;color:#894d00}#status.ok{color:#006350;background:#a9f2dc}.two{grid-template-columns:1fr 1fr}b{overflow-wrap:anywhere}#events{max-height:305px;overflow:auto}#events .row{font-size:14px}@media(max-width:680px){.grid{grid-template-columns:1fr}section{padding:15px}}button,select{background:transparent;border:1px solid #8095aa80;border-radius:8px;color:inherit;font:inherit;padding:6px 12px;cursor:pointer}body.dark{color-scheme:dark;background:#0b1520;color:#edf5fc}.dark section{background:#142331;border-color:#283b48}.dark small{color:#acc2ce}canvas{width:100%;height:68px;display:block;margin:10px 0}#runtime{max-height:263px;overflow:auto;font:13px/1.5 ui-monospace,monospace}#runtime .row{padding:7px 0}#runtime .error{color:#e25e56}#runtime .warn{color:#c58114}#logbox{margin-bottom:16px}.row span{overflow-wrap:anywhere}
</style><header><div><b>Flow Device Agent</b><span>로컬 진단　·　읽기 전용</span><button id="theme">테마 전환</button></div></header>
<main><div class="row"><div><h1 id="name">장치 확인 중</h1><small id="info"></small></div><span id="status" role="status">확인 중</span></div>
<div class="grid" id="metrics"></div><div class="grid two"><section><h2>연결 및 인증서</h2><div id="network"></div></section><section><h2>실행 프로그램</h2><div id="apps"></div></section></div>
<section id="logbox"><div class="row"><h2>Node-RED 실시간 로그 요약</h2><select aria-label="로그 수준" id="level"><option value="">전체 수준</option><option value="error">오류</option><option value="warn">경고</option><option value="info">정보</option><option value="debug">디버그</option></select><button id="pause">일시정지</button></div><small>최근 60줄 · 원문과 페이로드는 제외합니다.</small><div id="runtime"></div></section>
<section style="margin-bottom:16px"><details><summary>프로그램 상태 및 장애 이력 · 최근 64건</summary><div id="changes"></div></details></section>
<section><div class="row"><h2>최근 Agent 이벤트</h2><a href="/diagnostics.json" download>진단 JSON 다운로드</a></div><div id="events"></div></section><p><small id="notice">2초마다 상태 갱신</small></p></main>
<script nonce="${nonce}">
const by=id=>document.getElementById(id)
const add=(el,tag,text)=>{const n=document.createElement(tag);n.textContent=text;el.append(n);return n}
function row(id,key,value){const el=add(by(id),'div','');el.className='row';add(el,'span',key);add(el,'b',value)}
const label={deployed:'배포 완료',recovered:'복구 완료',offline:'통신 단절',online:'재연결',exit:'프로세스 종료','agent-start':'Agent 시작',watchdog:'무응답 감지',running:'실행 중',failed:'배포 실패',recovering:'복구 중',stopped:'중지됨',unknown:'상태 확인 필요'}
function theme(dark){document.body.classList.toggle("dark",dark);by("theme").textContent=dark?"라이트 모드":"다크 모드"}
theme(localStorage.theme?localStorage.theme==="dark":matchMedia("(prefers-color-scheme: dark)").matches)
by("theme").onclick=()=>{const d=!document.body.classList.contains("dark");theme(d);localStorage.theme=d?"dark":"light"}
let frozen=false,logs=[]
function render(){
by("runtime").replaceChildren()
for(const l of logs.slice().reverse()){
if(by("level").value&&by("level").value!==l.level)continue
row("runtime",l.time+"  "+l.level.toUpperCase(),l.topic)
by("runtime").lastChild.classList.add(l.level)
}
if(!by("runtime").children.length)add(by("runtime"),"p","표시할 로그가 없습니다.")
}
by("level").onchange=render
by("pause").onclick=()=>{frozen=!frozen;by("pause").textContent=frozen?"갱신 재개":"일시정지"}
async function update(){
 try{
 const r=await (await fetch('/status')).json()
 for(const id of ['metrics','network','apps','events','changes'])by(id).replaceChildren()
 if(!frozen){logs=r.runtimeLog||[];render()}
 by('name').textContent=r.name||'장치 등록 대기'
 by('info').textContent=[r.os,r.arch,'Agent '+(r.agent||'—')].join(' · ')
 by('status').textContent=r.connected?'● 관리 서버 연결됨':r.stale?'상태 수신 대기':'관리 서버 연결 끊김'
 by('status').className=r.connected?'ok':''
 for(const [key,v] of [['CPU',r.cpu],['메모리',100*r.memory/r.total],['디스크',r.disk]]){
 const s=add(by('metrics'),'section','');add(s,'small',key);add(s,'strong',Number.isFinite(v)?v.toFixed(1)+'%':'—')
 const chart=add(s,"canvas","");chart.width=600;chart.height=136;chart.setAttribute("aria-label",key+" 최근 5분")
 const ctx=chart.getContext("2d"),i=key==="CPU"?1:key==="메모리"?2:3
 ctx.strokeStyle="#869baa40";for(let y=8;y<136;y+=40){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(600,y);ctx.stroke()}
 ctx.strokeStyle=["","#10aa94","#568fe1","#bd8b36"][i];ctx.lineWidth=4;ctx.beginPath()
 const duration=Math.max(15000,r.received-(r.samples[0]?.[0]||0))
 for(const a of r.samples)if(Number.isFinite(a[i]))ctx.lineTo(600-598*(r.received-a[0])/duration,128-a[i]*1.2)
 ctx.stroke();add(s,"small","최근 "+Math.max(0,Math.round((r.received-(r.samples[0]?.[0]||r.received))/1000))+"초 · 최대 5분")
 const bar=add(s,'progress','');bar.max=100;bar.value=v||0;bar.setAttribute('aria-label',key)
 }
 row('network','관리 서버',r.server)
 row('network','마지막 통신',r.last==null?'기록 없음':(r.last+Math.floor((Date.now()-r.received)/1000))+'초 전')
 row('network','인증서 만료',r.certificate?new Date(r.certificate).toLocaleDateString('ko-KR')+' · '+Math.ceil((r.certificate-Date.now())/86400000)+'일':'미설정')
 row('network','로컬 TCP '+(r.port||''),r.listening?'응답 확인':'응답 없음')
 for(const x of r.probes)row("network",x.name+" · TCP "+x.port,x.reachable?"포트 연결됨":"연결 실패")
 row('network','로그 대기 / 유실',(r.logPending||0)+' / '+(r.logDropped||0))
 row('apps','Node-RED '+(r.redVersion||''),r.status||'대기')
 row('apps','적용 버전 / 재시작','v'+(r.current||0)+' / '+(r.restarts||0)+'회')
 if(r.processBytes)row("apps","Node-RED 자원",Number(r.processCpu||0).toFixed(1)+"% · "+(r.processBytes/1048576).toFixed(1)+" MiB")
 for(const a of r.apps)row("apps",a.name+" "+a.version,a.status==="unknown"?label.unknown:(a.paused?"전송 중지":a.percent!=null?"전송 "+a.percent+"%":label[a.status]||a.status)+(a.retries?" · 재시작 "+a.retries+"회":""))
 if(!r.apps.length)add(by('apps'),'small','추가 프로그램의 상태 보고가 없습니다.')
 for(const a of r.appEvents)row("changes",new Date(a.time).toLocaleString("ko-KR"),a.name+" "+a.version+" · "+(label[a.status]||a.status)+" · 재시작 "+a.retries+"회")
 if(!r.appEvents.length)add(by("changes"),"small","기록된 상태 변경이 없습니다.")
 for(const x of (r.agentEvents||[]).slice().reverse())row('events',new Date(x.time).toLocaleString('ko-KR'),(label[x.kind]||x.kind)+' · v'+x.version)
 by('notice').textContent=[r.cpuHigh&&'CPU 과부하',r.ramHigh&&'메모리 부족',r.diskLow&&'디스크 부족',r.stateError&&'상태 저장 오류',r.logWriteError&&'로그 저장 오류',r.certificate&&r.certificate-Date.now()<14*86400000&&'인증서 갱신 확인 필요'].filter(Boolean).join(' · ')||'2초마다 상태 갱신'
 }catch{by('status').className='';by('status').textContent='Agent 연결 끊김'}finally{setTimeout(update,2000)}
}
update()</script></html>`);
});
server.on("error", (e) => {
  console.error("로컬 진단 서버", e.code);
  process.exit(1);
});
server.listen(Number(port), "127.0.0.1");
lines.on("close", () => {
  server.close();
  server.closeAllConnections();
});
