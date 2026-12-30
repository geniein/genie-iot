import { tr, locale } from "./i18n.mjs";
import {namespace} from "./uns";
import React,{useEffect,useState,useRef} from "react";
import {Maximize,Minimize,Activity,ChartNoAxesCombined,Gauge,Radio,Bell,Play,Plus,GripVertical,ArrowLeft,ArrowRight,Trash2,LayoutGrid,Link2,Settings2,Monitor,Save,Pencil,CloudUpload} from "lucide-react";
import {useAsk} from "./dialogs";
import "./boards.css";

const types={VALUE:["측정값",Activity],GAUGE:["게이지",Gauge],TREND:["추세",ChartNoAxesCombined],STATE:["상태",Radio],EVENT:["알람",Bell],CONTROL:["제어",Play]};
const audiences={PRIVATE:"관리자 전용",OPS:"팀 운영자 이상",TEAM:"팀 전체"};
const colors={blue:"파랑",teal:"청록",orange:"주황",violet:"보라"};
const qualities={GOOD:"정상",BAD:"불량",UNCERTAIN:"불확실",STALE:"지연",WAITING:"수신 대기",UNBOUND:"미연결",TYPE_ERROR:"형식 오류",CALC_ERROR:"계산 오류",DISABLED:"사용 중지",READY:"호출 가능"};
const time=n=>n?new Date(n).toLocaleTimeString(locale(),{hour12:false}):"—";
const format=v=>v==null?"—":typeof v==="number"?v.toLocaleString(locale(),{maximumFractionDigits:4}):typeof v==="boolean"?(v?"ON":"OFF"):String(v);
const blank=()=>({title:"",audience:"PRIVATE",widgets:[]});

function Trend({points}){
  const series=points.slice().reverse();
  const valid=p=>p.quality==="GOOD"&&Number.isFinite(p.value);
  const good=series.filter(valid);
  if(!good.length)return <p>{tr("최근 1시간에 정상 측정값이 없습니다.")}</p>;
  const min=Math.min(...good.map(p=>p.value)),max=Math.max(...good.map(p=>p.value));
  const first=series[0].time,last=series.at(-1).time;
  const x=p=>first===last?200:5+390*(p.time-first)/(last-first);
  const y=p=>min===max?47:84-74*(p.value-min)/(max-min);
  const path=series.map((p,i)=>valid(p)?((i&&valid(series[i-1])?"L":"M")+x(p)+" "+y(p)):"").join(" ");
  return <div className="bd-trend">
    <svg viewBox="0 0 400 94" preserveAspectRatio="none" role="img" aria-label={tr("최근 1시간 추세 · 최소 ")+format(min)+tr(" 최대 ")+format(max)}>
      {[10,47,84].map(n=><path key={n} d={"M0 "+n+"H400"} stroke="var(--bd-line)" strokeDasharray="4 4"/>)}
      <path d={path} fill="none" stroke="currentColor" strokeWidth="2.5" vectorEffect="non-scaling-stroke"/>
      {series.map((p,i)=>valid(p)&&(i===series.length-1||!valid(series[i+1]))?<circle key={i} cx={x(p)} cy={y(p)} r="3" fill="currentColor"/>:null)}
    </svg>
    <div className="bd-row"><small>{time(first)}</small><small>{format(min)} – {format(max)}</small><small>{time(last)}</small></div>
  </div>;
}

function Dial({w,t}){
  const pct=Number.isFinite(t.value)?Math.min(100,Math.max(0,100*(t.value-w.min)/(w.max-w.min))):0;
  return <div className="bd-dial">
    <svg viewBox="0 0 200 115" role="img" aria-label={w.title+" "+format(t.value)}>
      <path d="M15 97A85 85 0 0 1 185 97" fill="none" stroke="var(--bd-line)" strokeWidth="14" strokeLinecap="round"/>
      {pct>0 && <path d="M15 97A85 85 0 0 1 185 97" pathLength="100" strokeDasharray={pct+" 100"} fill="none" stroke="currentColor" strokeWidth="14" strokeLinecap="round"/>}
    </svg>
    <b>{format(t.value)} <small>{t.unit}</small></b>
    <div className="bd-row"><small>{w.min}</small><small>{w.max}</small></div>
  </div>;
}

function Tile({w,t,run,editing,path}){
  const Icon=types[w.type][1];
  if(editing&&unlinked(w))t=sample(w);
  return <>
    <div className="bd-row bd-heading"><Icon size={17}/><strong>{w.title}</strong>
      {t&&<span className={["GOOD","READY"].includes(t.quality)?"bd-ok":"bd-warn"}>{tr(qualities[t.quality])||tr(t.quality)}</span>}
    </div>
    <small>{unlinked(w)?tr("미연결 · 샘플 미리보기"):(path||w.asset)+" · "+w.property}</small>
    {!t?<div className="bd-placeholder"><Icon size={34}/>{tr(types[w.type][0])}</div>:
    w.type==="CONTROL"?<div className="bd-action">
      <p>{tr("호출 인수 ")}<b>{w.argument}</b></p>
      <button className="bd-primary" disabled={editing||!run||t.quality!=="READY"} onClick={()=>run(w)}><Play size={15}/>{editing?tr("미리보기"):run?tr("실행 요청"):tr("관리자 전용")}</button>
    </div>:w.type==="GAUGE"?<Dial w={w} t={t}/>:w.type==="EVENT"?<>
      <b className={t.active?"bd-warn":"bd-ok"}>{tr("발생 중 ")}{t.active}{tr("건")}</b>
      {t.points.map((p,i)=><div className="bd-row bd-event" key={i}><small>{time(p.time)}</small><span>{p.label}</span><b>{tr({RAISE:"발생",CLEAR:"복귀",ACK:"확인"}[p.quality])}</b></div>)}
      {!t.points.length&&<small>{tr("24시간 내 이벤트 없음")}</small>}
    </>:<>
      <div className={"bd-number "+(w.type==="TREND"?"compact":"")}>
        {w.type==="STATE"&&<i className={(t.quality==="GOOD"||t.quality==="샘플")&&t.value?"on":""}/>}
        {format(t.value)} <small>{t.unit}</small>
      </div>
      {w.type==="TREND"?<Trend points={t.points}/>:<small>{tr("측정 ")}{time(t.time)}</small>}
    </>}
  </>;
}

function choices(model,type){
  if(!model)return [];
  if(type==="CONTROL")return model.catalog.services.filter(s=>s.operation==="REMOTE").map(s=>({asset:s.asset,property:s.name,source:s.source}));
  const numeric=["TREND","GAUGE"].includes(type);
  return [...model.bindings.filter(b=>{
    const a=model.assets.find(a=>a.name===b.asset);
    return !numeric||model.templates.find(t=>t.name===a.template)?.fields.some(f=>f.name===b.property&&f.type==="NUMBER");
  }),...model.formulas].map(b=>({asset:b.asset,property:b.property,source:null}));
}

const emptyLink={asset:"",property:"",source:null};
const unlinked=w=>!w.asset&&!w.source;
const raw=w=>!w.asset&&!!w.source;
const numeric=type=>["TREND","GAUGE"].includes(type);
const labelFor=(type,link)=>[link.property,tr(types[type][0])].filter(Boolean).join(" ").slice(0,64);
function widget(type,link,i){
  return {type,title:labelFor(type,link),asset:link.asset,property:link.property,source:link.source,
    span:type==="TREND"?2:1,min:0,max:100,argument:0,color:Object.keys(colors)[i%4]};
}
function sample(w){
  const now=Date.now();
  return {quality:"샘플",time:now,value:w.type==="STATE"?true:w.type==="GAUGE"?w.min+(w.max-w.min)*.64:64,
    active:1,points:w.type==="EVENT"?[{time:now,quality:"RAISE",label:"상한 초과 예시"}]:
      [64,58,61,52,54,45,49].map((value,i)=>({value,time:now-i*60000,quality:"GOOD"}))};
}
function DataPicker({api,team,model,dragging,insert,connect,w,full,generate}){
  const [src,setSrc]=useState(""),[q,search]=useState(""),[after,page]=useState("");
  const [result,set]=useState(null),[refresh,retry]=useState(0);
  const {entries}=namespace(model);
  const groups=React.useMemo(()=>{
    const byAsset=new Map();
    for(const link of choices(model,"VALUE")){
      if(!byAsset.has(link.asset))byAsset.set(link.asset,[]);
      byAsset.get(link.asset).push(link);
    }
    return entries.filter(e=>e.asset&&byAsset.has(e.asset.name)).map(e=>({path:e.path,links:byAsset.get(e.asset.name)}));
  },[model]);
  useEffect(()=>{
    set(null);
    if(!src)return;
    let active=true;
    const timer=setTimeout(()=>api("industrial",{team,action:"view",source:src,query:q,after})
      .then(r=>{if(active)set(r.page);}).catch(e=>{if(active)set({error:e.message});}),220);
    return ()=>{active=false;clearTimeout(timer);};
  },[src,q,after,refresh,api,team]);
  function row(link,kind){
    const allowed=w&&w.type!=="CONTROL"&&!(raw(link)&&w.type==="EVENT")&&(!numeric(w.type)||kind==="NUMBER");
    const type=kind==="BOOLEAN"?"STATE":"VALUE";
    const item={type,link};
    return <div key={link.property} className="bd-source-row">
      <button disabled={full} draggable={!full} onDragStart={e=>{e.dataTransfer.setData("text/plain",link.property);dragging(item);}}
        onDragEnd={()=>dragging(null)} onClick={()=>insert(type,link)} title={tr("클릭하거나 캔버스로 끌어 새 위젯 추가")}><Plus size={14}/>{link.property}</button>
      {allowed&&<button aria-label={link.property+tr(" 연결")} onClick={()=>connect(link)}>{tr("연결")}</button>}
    </div>;
  }
  const tree=React.useMemo(()=>{
    const root=new Map();
    for(const {path,links} of groups){
      const matched=links.filter(l=>(path+"/"+l.property).toLowerCase().includes(q.toLowerCase()));
      if(!matched.length)continue;
      let children=root,node;
      for(const name of path.split("/")){
        if(!children.has(name))children.set(name,{children:new Map(),assets:[]});
        node=children.get(name);
        children=node.children;
      }
      node.assets.push({path,links,matched});
    }
    return root;
  },[groups,q]);
  function branches(nodes){
    return [...nodes].map(([name,{children,assets}])=>
      <details key={name} open={!!q||!assets.length||groups.length===1}>
        <summary>{name}</summary>
        {assets.map(({path,links,matched})=><div key={links[0].asset}>
          <button disabled={full} onClick={()=>generate(path,links)}>{tr("기본 구성 추가")}</button>
          {matched.map(link=>row(link,fieldKind(model,link)))}
        </div>)}
        {!!children.size&&<div className="bd-branch">{branches(children)}</div>}
      </details>);
  }
  return <div className="bd-picker">
    <h3>{tr("데이터 연결")}</h3>
    <select aria-label={tr("데이터 위치")} value={src} onChange={e=>{setSrc(e.target.value);page("");search("");set(null);}}>
      <option value="">{tr("UNS · 설비 속성")}</option>
      {model.sources.map(s=><option key={s.id} value={s.id}>{tr("수집 태그 · ")}{s.name}</option>)}
    </select>
    <input type="search" aria-label={tr("데이터 검색")} placeholder={src?tr("태그 검색"):tr("설비 또는 속성 검색")} value={q} onChange={e=>{search(e.target.value);page("");set(null);}}/>
    <small>{tr("이름을 누르거나 끌어 추가하세요. 연결을 누르면 선택한 위젯에 적용됩니다.")}</small>
    <div className="bd-sources">{src?<>
      {!result?tr("조회 중…"):tr(result.error)||(!result.rows.length?tr("수신된 태그가 없습니다."):result.rows.map(({tag,sample})=>
        row({asset:"",property:tag,source:src},typeof sample.value==="number"?"NUMBER":typeof sample.value==="boolean"?"BOOLEAN":"TEXT")))}
      {after&&<button onClick={()=>page("")}>{tr("처음으로")}</button>}
      {result?.more&&<button onClick={()=>page(result.rows.at(-1).tag)}>{tr("다음 100개")}</button>}
      <button onClick={()=>retry(refresh+1)}>{tr("태그 새로고침")}</button>
    </>:groups.length?(tree.size?branches(tree):tr("일치하는 설비나 속성이 없습니다.")):<small>{tr("연결된 속성이 없습니다. 위에서 수집원을 선택하거나 샘플로 먼저 배치하세요.")}</small>}</div>
  </div>;
}
function fieldKind(model,link){
  const a=model.assets.find(a=>a.name===link.asset);
  return model.templates.find(t=>t.name===a?.template)?.fields.find(f=>f.name===link.property)?.type||"NUMBER";
}

function Editor({layout,change,model,tiles,api,team}){
  const [selected,select]=useState(0),[drag,dragging]=useState(null);
  const list=layout.widgets;
  const w=list[selected];
  function patch(data){change({...layout,...data});}
  function update(data){patch({widgets:list.map((v,i)=>i===selected?{...v,...data}:v)});}
  function move(from,to){
    if(from===to||from<0||to<0||to>=list.length)return;
    const next=list.slice();
    next.splice(to,0,...next.splice(from,1));
    patch({widgets:next});select(to);
  }
  function add(type,at=list.length,link=choices(model,type)[0]||emptyLink){
    if(list.length>=24)return;
    const next=list.slice();
    next.splice(at,0,widget(type,link,list.length));
    patch({widgets:next});select(at);
  }
  function connect(link){
    update({...link,title:w.title===labelFor(w.type,w)?labelFor(w.type,link):w.title});
  }
  function generate(path,links){
    const items=links.map(l=>[fieldKind(model,l)==="BOOLEAN"?"STATE":"VALUE",l]);
    const number=links.find(l=>fieldKind(model,l)==="NUMBER");
    if(number)items.push(["TREND",number],["GAUGE",number]);
    const alarm=links.find(l=>model.rules.some(r=>r.asset===l.asset&&r.property===l.property));
    if(alarm)items.push(["EVENT",alarm]);
    const added=items.slice(0,24-list.length).map(([type,l],i)=>widget(type,l,list.length+i));
    patch({title:layout.title||path.slice(0,80),widgets:[...list,...added]});select(list.length);
  }
  function drop(e,i){
    e.preventDefault();e.stopPropagation();
    if(drag?.link)add(drag.type,i,drag.link);
    if(typeof drag==="string")add(drag,i);
    if(typeof drag==="number")move(drag,Math.min(i,list.length-1));
    dragging(null);
  }
  const opts=w?choices(model,w.type):[];
  return <>
    <div className="bd-row bd-meta">
      <label>{tr("대시보드 이름")}<input placeholder={tr("예: 1공장 공기압축기")} maxLength={80} value={layout.title} onChange={e=>patch({title:e.target.value})}/></label>
      <label>{tr("게시 대상")}<select value={layout.audience} onChange={e=>patch({audience:e.target.value})}>{Object.entries(audiences).map(([k,v])=><option value={k} key={k}>{tr(v)}</option>)}</select></label>
    </div>
    <div className="bd-tools">{Object.entries(types).map(([k,[name,Icon]])=>{
      const enabled=list.length<24;
      return <button key={k} disabled={!enabled} title={enabled?tr("클릭하거나 배치 영역으로 끌어오세요"):tr("위젯은 최대 24개입니다")}
        draggable={enabled} onDragStart={e=>{e.dataTransfer.setData("text/plain",k);dragging(k);}} onDragEnd={()=>dragging(null)} onClick={()=>add(k)}><Icon size={16}/>{tr(name)}</button>;
    })}<small>{list.length} / 24</small></div>
    <div className="bd-edit">
      <div className="bd-canvas" onDragOver={e=>e.preventDefault()} onDrop={e=>drop(e,list.length)}>
        {!list.length&&<div className="bd-empty"><LayoutGrid size={36}/><b>{tr("위젯부터 배치해 보세요")}</b>
          <p>{tr("위 도구로 위젯을 추가하거나 데이터 연결에서 설비를 열어 기본 구성을 추가하세요.")}</p><small>{tr("데이터 없이도 샘플을 확인하고 편집본을 저장할 수 있습니다.")}</small></div>}
        <div className="bd-grid">{list.map((item,i)=><div key={i} role="button" tabIndex={0} aria-label={tr("위젯 ")+(i+1)+" "+item.title}
          className={"bd-tile "+item.color+(selected===i?" chosen":"")} style={{"--span":item.span}}
          onKeyDown={e=>{if(e.key==="Enter")select(i);}} onClick={()=>select(i)} draggable
          onDragStart={e=>{e.dataTransfer.setData("text/plain",String(i));dragging(i);}}
          onDrop={e=>drop(e,i)} onDragEnd={()=>dragging(null)}>
          <GripVertical className="bd-grip" size={16}/><Tile w={item} path={raw(item)?model.sources.find(s=>s.id===item.source)?.name:namespace(model).paths.get(item.asset)} t={tiles?.[i]} editing/>
        </div>)}</div>
      </div>
      <aside className="bd-panel">
        <h3><Settings2 size={17}/>{tr(" 위젯 설정")}</h3>
        {!w?<p>{tr("위젯을 선택하면 연결할 설비와 표시 방식을 지정할 수 있습니다.")}</p>:<>
          <label>{tr("표시 제목")}<input maxLength={64} value={w.title} onChange={e=>update({title:e.target.value})}/></label>
          <label>{w.type==="CONTROL"?tr("설비 · 원격 서비스"):tr("설비 · 속성")}<select value={raw(w)?"tag":opts.findIndex(o=>o.asset===w.asset&&o.property===w.property&&o.source===w.source)}
            onChange={e=>connect(opts[Number(e.target.value)]||emptyLink)}>
            <option value="-1">{tr("미연결 · 샘플")}</option>
            {raw(w)&&<option value="tag">{tr("수집 태그 · ")}{w.property}</option>}
            {opts.map((o,i)=><option value={i} key={i}>{namespace(model).paths.get(o.asset)}/{o.property}</option>)}</select></label>
          {w.type==="CONTROL"&&!opts.length&&<small>{tr("서비스·구독에서 원격 서비스를 등록하세요.")}</small>}
          {w.type==="EVENT"&&<small>{tr("알람 규칙을 설정한 설비 속성에 연결하세요.")}</small>}
          {numeric(w.type)&&<small>{tr("숫자형 속성 또는 수집 태그만 연결할 수 있습니다.")}</small>}
          {w.type==="GAUGE"&&<div className="bd-row">{["min","max"].map(k=><label key={k}>{k==="min"?tr("최소"):tr("최대")}<input type="number" value={w[k]??""} onChange={e=>update({[k]:e.target.value===""?null:Number(e.target.value)})}/></label>)}</div>}
          {w.type==="CONTROL"&&<label>{tr("호출 인수")}<input type="number" value={w.argument??""} onChange={e=>update({argument:e.target.value===""?null:Number(e.target.value)})}/></label>}
          <label>{tr("너비")}<select value={w.span} onChange={e=>update({span:Number(e.target.value)})}>{[1,2,3].map(n=><option key={n} value={n}>{n}{tr("열")}</option>)}</select></label>
          <div className="bd-row bd-colors">{Object.entries(colors).map(([c,label])=><button key={c} className={c} aria-label={tr(label)} aria-pressed={w.color===c} onClick={()=>update({color:c})}/>)}</div>
          <div className="bd-row"><button title={tr("앞으로")} disabled={!selected} onClick={()=>move(selected,selected-1)}><ArrowLeft size={15}/></button>
            <button title={tr("뒤로")} disabled={selected===list.length-1} onClick={()=>move(selected,selected+1)}><ArrowRight size={15}/></button>
            <button onClick={()=>{patch({widgets:list.filter((_,i)=>i!==selected)});select(Math.max(0,selected-1));}}><Trash2 size={15}/>{tr("제거")}</button></div>
        </>}
        <DataPicker {...{api,team,model,dragging,connect,w,generate}} full={list.length>=24} insert={(type,link)=>add(type,list.length,link)}/>
      </aside>
    </div>
  </>;
}

export function Boards({api,team,admin,initial,dirty}){
  const ask=useAsk();
  const [boards,setBoards]=useState([]),[id,select]=useState(initial||""),[model,setModel]=useState();
  const [draft,edit]=useState(null),[live,show]=useState(null),[error,fail]=useState(""),[notice,tell]=useState("");
  const [busy,lock]=useState(false),[refresh,reload]=useState(0),[copyUrl,link]=useState("");
  const [call,track]=useState(null);
  useEffect(()=>()=>{dirty.current=false;},[dirty]);
  const board=boards.find(b=>b.id===id);
  const request=(action,params={})=>api("boards",{action,team,...params});
  useEffect(()=>{
    let active=true;
    request("boardList").then(list=>{
      if(!active)return;
      setBoards(list);
      if(!id && list.length)select(list[0].id);
    }).catch(e=>{if(active)fail(e.message);});
    return ()=>{active=false;};
  },[team,refresh]);
  useEffect(()=>{
    show(null);
    if(draft&&!draft.widgets.length || !draft&&!board?.published)return;
    let active=true,timer;
    async function poll(){
      try{
        const next=await request(draft?"boardPreview":"boardLive",draft?{layout:{...draft,title:draft.title.trim()||"미리보기"}}:{boardId:id});
        if(active){show(next);fail("");}
      }catch(e){
        if(active){show(null);fail(e.message);if(e.status===403){reload(x=>x+1);return;}}
      }
      if(active)timer=setTimeout(poll,3000);
    }
    timer=setTimeout(poll,draft?350:0);
    return ()=>{active=false;clearTimeout(timer);};
  },[id,draft,board?.revision,!!board?.published]);
  useEffect(()=>{
    if(!call?.requestId||call.status!=="PENDING")return;
    let active=true,timer;
    async function check(){
      try{
        const result=await api("industrial",{team,action:"calls",requestId:call.requestId});
        if(active&&result[0]&&result[0].status!=="PENDING"){track(result[0]);return;}
      }catch(e){if(active)fail(e.message);}
      if(active)timer=setTimeout(check,1200);
    }
    check();
    return ()=>{active=false;clearTimeout(timer);};
  },[call]);
  useEffect(()=>{
    if(!draft&&!boards.length&&!error){
      const t=setInterval(()=>reload(x=>x+1),5000);
      return ()=>clearInterval(t);
    }
  },[draft,boards.length,error]);
  function choose(next){
    show(null);select(next);edit(null);tell("");fail("");link("");track(null);
    dirty.current=false;
  }
  async function start(fresh){
    lock(true);fail("");
    try{
      const data=await api("industrial",{team,action:"view"});
      setModel(data.model);
      choose(fresh?"":id);
      edit(fresh?blank():board.draft);
    }catch(e){fail(e.message);}
    finally{lock(false);}
  }
  async function save(action){
    const publishing=action==="boardPublish",remove=action==="boardDelete";
    if(action!=="boardSave"&&!await ask(publishing?tr("대시보드 게시"):remove?tr("대시보드 삭제"):tr("게시 중단"),
      publishing?board.draft.title+" · "+tr(audiences[board.draft.audience])+tr("에 저장된 편집본을 게시합니다."):remove?tr("게시본과 편집본을 함께 삭제합니다."):tr("공유 링크에서 더 이상 볼 수 없습니다."),
      publishing?tr("게시"):remove?tr("삭제"):tr("중단"),!publishing))return;
    lock(true);fail("");
    try{
      const next=await request(action,{boardId:id||null,boardRevision:board?.revision,layout:action==="boardSave"?draft:undefined});
      const list=remove?boards.filter(b=>b.id!==id):[next,...boards.filter(b=>b.id!==next.id)];
      setBoards(list);choose(remove?list[0]?.id||"":next.id);
      tell(action==="boardSave"&&draft.widgets.some(unlinked)?tr("샘플 배치를 편집본에 저장했습니다."):tr(({boardSave:"편집본을 저장했습니다. 게시하면 공유 화면에 반영됩니다.",boardPublish:"게시했습니다.",boardWithdraw:"게시를 중단했습니다.",boardDelete:"삭제했습니다."})[action]));
    }catch(e){fail(e.message);}
    finally{lock(false);}
  }
  async function run(w){
    if(!await ask(tr("설비 서비스 호출"),w.asset+" · "+w.property+"("+w.argument+tr(") 실행을 요청합니다."),tr("호출"),true))return;
    lock(true);tell("");
    try{
      track(await api("industrial",{team,action:"remote",revision:live.revision,name:w.property,argument:w.argument,requestId:crypto.randomUUID()}));
    }catch(e){tell(e.message);}
    finally{lock(false);}
  }
  async function copy(){
    const url=new URL("/",location.origin);
    url.searchParams.set("team",team);url.searchParams.set("board",id);
    link(url.href);
    try{await navigator.clipboard.writeText(url.href);tell(tr("주소를 복사했습니다. 게시 대상 계정으로 로그인해야 열립니다."));}
    catch{tell(tr("아래 주소를 복사하세요. 게시 대상 계정으로 로그인해야 열립니다."));}
  }
  const canRun=admin&&!busy&&call?.status!=="PENDING";
  const root=useRef(null);
  const [full,setFull]=useState(false);
  useEffect(()=>{
    const sync=()=>setFull(document.fullscreenElement===root.current);
    document.addEventListener("fullscreenchange",sync);
    return ()=>document.removeEventListener("fullscreenchange",sync);
  },[]);
  const pending=board?.draft?.widgets.filter(unlinked).length;
  return <section ref={root} className="boards">
    <div className="bd-bar">
      {draft?<><b><Pencil size={15}/>{tr(" 편집 중")}</b><small>{draft.widgets.some(unlinked)?tr("미연결 위젯은 샘플로 표시됩니다"):tr("실시간 미리보기")}</small><span className="bd-space"/>
        <button disabled={busy} onClick={async()=>{if(!dirty.current||await ask(tr("편집 취소"),tr("저장하지 않은 변경 사항을 버립니다."),tr("취소하기"),true)){choose(id||boards[0]?.id||"");}}}>{tr("취소")}</button>
        <button className="bd-primary" disabled={busy||!draft.widgets.length||!draft.title.trim()} onClick={()=>save("boardSave")}><Save size={15}/>{tr("편집본 저장")}</button></>:
      <>
        {!!boards.length&&<select aria-label={tr("대시보드 선택")} value={id} onChange={e=>choose(e.target.value)}>
          {!board&&<option value={id}>{tr("선택하세요")}</option>}
          {boards.map(b=><option key={b.id} value={b.id}>{(b.draft||b.published).title}</option>)}
        </select>}
        {board?.published&&<button onClick={copy}><Link2 size={15}/>{tr("링크 복사")}</button>}
        {board?.published&&<button onClick={async()=>{try{if(full)await document.exitFullscreen();else await root.current.requestFullscreen();}catch{fail(tr("이 브라우저에서 전체화면을 열 수 없습니다."));}}}>{full?<Minimize size={15}/>:<Maximize size={15}/>}{full?tr("전체화면 종료"):tr("전체화면")}</button>}
        <span className="bd-space"/>
        {admin&&<>
          <button disabled={busy} onClick={()=>start(true)}><Plus size={16}/>{tr("새 대시보드")}</button>
          {board&&<>
            <button disabled={busy} onClick={()=>start(false)}><Pencil size={14}/>{tr("편집")}</button>
            <button className="bd-primary" disabled={busy||!!pending||JSON.stringify(board.draft)===JSON.stringify(board.published)} onClick={()=>save("boardPublish")}><CloudUpload size={16}/>{tr("게시")}</button>
            {board.published&&<button disabled={busy} onClick={()=>save("boardWithdraw")}>{tr("게시 중단")}</button>}
            <button title={tr("대시보드 삭제")} disabled={busy} onClick={()=>save("boardDelete")}><Trash2 size={15}/></button>
          </>}
        </>}
      </>}
    </div>
    {!draft&&!!pending&&<div className="bd-warn">{tr("편집본에 미연결 위젯이 ")}{pending}{tr("개 있습니다. 편집에서 데이터를 연결한 뒤 게시하세요.")}</div>}
    {copyUrl&&<input aria-label={tr("공유 주소")} readOnly value={copyUrl} onFocus={e=>e.target.select()}/>}
    {notice&&<div role="status">{tr(notice)}</div>}
    {error&&<div role="alert">{tr(error)} <button onClick={()=>location.reload()}>{tr("다시 열기")}</button></div>}
    {call&&<div role="status">{call.service} · {tr(({PENDING:"응답 대기",SUCCEEDED:"성공",FAILED:"실패",TIMEOUT:"기한 초과 · 장치 확인 필요",UNAVAILABLE:"전송 불가"})[call.status])}{tr(" · 결과 ")}{format(call.result)}</div>}
    {draft?<Editor api={api} team={team} layout={draft} model={model} tiles={live?.tiles} change={next=>{dirty.current=true;edit(next);}}/>:
      live?<><div className="bd-title"><div><small>{tr(audiences[live.layout.audience])}{tr(" · 게시본")}</small><h2>{live.layout.title}</h2></div>
        <span className="bd-ok"><Radio size={15}/>{tr(" 실시간 · ")}{time(live.time)}</span></div>
        <div className="bd-grid">{live.layout.widgets.map((w,i)=><article className={"bd-tile "+w.color} key={i} style={{"--span":w.span}}>
          <Tile w={w} path={raw(w)?"수집 태그":live.paths?.[w.asset]} t={live.tiles[i]} run={canRun?run:null}/>
        </article>)}</div>
        <small>{tr("3초마다 갱신 · 추세는 최근 1시간 최대 120건 · 알람은 최근 24시간 최대 5건")}</small></>:
      !error&&<div className="bd-empty"><Monitor size={40}/>
        <b>{board?.published?tr("측정값 불러오는 중"):board?tr("편집본 저장 완료"):id?tr("열 수 없는 대시보드입니다"):tr("게시된 대시보드가 없습니다")}</b>
        <p>{board&&!board.published?tr("게시를 눌러 저장한 화면을 공개하세요."):!board&&admin?tr("새 대시보드에서 설비의 측정값, 추세와 알람을 구성하세요."):""}</p>
      </div>}
  </section>;
}
