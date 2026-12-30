import { tr, locale } from "./i18n.mjs";
import React,{useState,useRef,useEffect} from "react";
import {Folder,Box,ChevronDown,ChevronRight,Search,Plus,Copy,Download,X,PanelRightOpen} from "lucide-react";

const cache=new WeakMap();
export function namespace(model){
  if(cache.has(model))return cache.get(model);
  const parents=new Map(model.catalog.links.filter(l=>l.relation==="PARENT").map(l=>[l.child,l.target]));
  const byName=new Map(model.assets.map(a=>[a.name,a]));
  const paths=new Map();
  for(const a of model.assets){
    let key=a.name;
    const chain=[];
    while(byName.has(key)&&!paths.has(key)){
      chain.push(byName.get(key));key=parents.get(key);
      if(chain.length>byName.size)throw Error(tr("설비 순환 관계"));
    }
    for(const item of chain.reverse()){
      const prefix=paths.get(parents.get(item.name))||item.folder;
      paths.set(item.name,[prefix,item.label||item.name].filter(Boolean).join("/"));
    }
  }
  const entries=[...(model.catalog.folders||[]).map(path=>({path})),
    ...model.assets.map(asset=>({asset,path:paths.get(asset.name)}))].sort((a,b)=>a.path.localeCompare(b.path,"ko"));
  const tree=new Map();
  for(const e of entries){
    const parent=e.path.split("/").slice(0,-1).join("/");
    if(!tree.has(parent))tree.set(parent,[]);
    tree.get(parent).push(e);
  }
  const result={paths,tree,entries,parents};
  cache.set(model,result);
  return result;
}

function ExportNode({binding,path,topic,uid,property}){
  const [status,set]=useState("");
  const incoming=!!topic;
  const payload=JSON.stringify([incoming?{id:Array.from(crypto.getRandomValues(new Uint8Array(8)),n=>n.toString(16).padStart(2,"0")).join(""),type:"flow uns in",name:path,
    topic,uid,property,broker:"",x:180,y:160,wires:[[],[]]}:
    {id:binding.tag.slice(4).replaceAll("-","").slice(0,16),type:"flow uns out",name:path,source:binding.source,
     tag:binding.tag,broker:"",confirmStorage:true,buffered:true,x:480,y:160,wires:[]}],null,2);
  async function copy(){
    try{await navigator.clipboard.writeText(payload);set("복사했습니다.");}
    catch{set("파일로 내려받아 Node-RED에서 가져오세요.");}
  }
  function download(){
    const a=document.createElement("a");
    a.href=URL.createObjectURL(new Blob([payload],{type:"application/json"}));
    a.download=incoming?"flow-uns-in.json":"flow-uns-out.json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
  }
  return <div className="strip-i">
    <b>Flow UNS {incoming?"In":"Out"} · {path}</b>
    <p>{incoming?tr("연동 노드 0.7.0 이상에서 첫 출력은 정상값, 두 번째는 이상·지연입니다."):tr("측정값을 msg.payload로 전달하세요.")}{tr(" 자동 연결 장치는 MQTT를 비우고, 수동 연결은 승인된 브로커를 선택하세요.")}</p>
    <div className="row"><button onClick={copy}><Copy size={14}/> {incoming?tr("수신 노드 복사"):tr("노드 복사")}</button>
      <button onClick={download}><Download size={14}/> {incoming?tr("수신 JSON 받기"):tr("JSON 받기")}</button><small role="status">{tr(status)}</small></div>
  </div>;
}

export function Explorer({api,team,uns,model,selected,selectAsset,template,source,selectSource,rows,readings,save,busy,open,Quality,ask}){
  const {paths,tree,entries,parents}=namespace(model);
  const [filter,search]=useState(""),[closed,collapse]=useState(new Set());
  const [folder,pick]=useState(null),[mode,edit]=useState(""),[prop,choose]=useState("");
  const [tagInput,setTag]=useState("");
  const trigger=useRef(null),panel=useRef(null),treeBox=useRef(null);
  useEffect(()=>{
    const root=treeBox.current;
    const item=root?.querySelector('[data-picked="true"]');
    if(!item)return;
    const box=root.getBoundingClientRect(),rect=item.getBoundingClientRect();
    if(rect.bottom>box.bottom||rect.top<box.top)root.scrollTop+=rect.top-box.top-box.height/2;
  },[selected?.name]);
  function dismiss(){
    choose("");setTag("");trigger.current?.focus();
  }
  useEffect(()=>{
    if(prop&&panel.current){
      panel.current.focus({preventScroll:true});
      if(window.matchMedia("(max-width:1050px)").matches)panel.current.scrollIntoView({block:"nearest"});
    }
  },[prop]);
  const asset=selected?.name;
  const picked=folder!==null && (folder===""||model.catalog.folders.includes(folder));
  const path=picked?folder:paths.get(asset)||"";
  function focus(e){
    edit("");choose("");setTag("");
    if(e.asset){pick(null);selectAsset(e.asset.name);}
    else pick(e.path);
  }
  function toggle(path){
    const next=new Set(closed);
    next.has(path)?next.delete(path):next.add(path);collapse(next);
  }
  function branch(parent,depth){
    return (tree.get(parent)||[]).map(e=>{
      const children=tree.has(e.path);
      const term=filter.trim().toLowerCase();
      if(term&&!e.path.toLowerCase().includes(term)&&!entries.some(x=>x.path.startsWith(e.path+"/")&&x.path.toLowerCase().includes(term)))return null;
      const expanded=!!term||!closed.has(e.path);
      const Icon=e.asset?Box:Folder;
      return <React.Fragment key={e.path}>
        <div className="uns-item" style={{paddingLeft:depth*15}} data-picked={path===e.path}>
          {children?<button aria-label={e.path+tr(" 펼치기")} aria-expanded={expanded} onClick={()=>toggle(e.path)}>
            {expanded?<ChevronDown size={15}/>:<ChevronRight size={15}/>}</button>:<span style={{width:25}}/>}
          <button title={e.path} aria-pressed={path===e.path} onClick={()=>focus(e)}><Icon size={16}/>{e.path.split("/").at(-1)}</button>
        </div>
        {children&&expanded&&branch(e.path,depth+1)}
      </React.Fragment>;
    });
  }
  const parentPath=mode==="move"?path.split("/").slice(0,-1).join("/"):path;
  const options=entries.filter(e=>!(mode==="folder"&&e.asset)&&!(mode==="move"&&(e.path===path||e.path.startsWith(path+"/"))));
  function submit(event){
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    const name=data.get("name").trim(),prefix=data.get("prefix");
    const parent=entries.find(e=>e.path===prefix)?.asset;
    if(mode==="folder"){
      const dest=[prefix,name].filter(Boolean).join("/");
      save("unsFolder",{folder:dest},()=>{focus({path:dest});collapse(new Set());search("");});
      return;
    }
    save(mode==="move"?"unsMove":"unsCreate",{name,asset:mode==="move"?asset:null,template:data.get("template"),
      folder:parent?"":prefix,parent:parent?.name||null},next=>{
      focus({asset:mode==="move"?selected:next.assets.at(-1)});collapse(new Set());search("");
    });
  }
  const enabled=model.sources.find(s=>s.id===source)?.enabled;
  const binding=model.bindings.find(b=>b.asset===asset&&b.property===prop);
  const fields=[...(template?.fields||[]),...model.formulas.filter(f=>f.asset===asset).map(f=>({name:f.property,unit:f.unit,computed:true}))];
  const hasAsset=!picked&&selected;
  const canDelete=picked&&folder&&!tree.has(folder);
  const currentParent=parents.get(asset);
  const isOutput=/^UNS\.[a-f0-9-]{36}$/;
  const good=readings.filter(r=>r.state==="GOOD").length;
  const selectedReading=readings.find(r=>r.property===prop);
  const display=v=>v===true?"ON":v===false?"OFF":String(v??"—");
  return <div className={"cols-i uns"+(prop&&!mode?" inspecting":"")}>
    <article>
      <div className="row"><h2>{tr("설비 트리")}</h2><small>{model.assets.length}{tr("대")}</small></div>
      <label className="uns-search"><Search size={15}/><input aria-label={tr("경로 검색")} placeholder={tr("공장, 라인, 설비 검색")} value={filter} onChange={e=>search(e.target.value)}/></label>

      <div className="uns-tree" ref={treeBox}>
        <div className="uns-item" data-picked={!path}><button onClick={()=>focus({path:""})}><Folder size={16}/>{tr("전체 설비")}</button></div>
        {branch("",0)}
        {filter.trim()&&!entries.some(x=>x.path.toLowerCase().includes(filter.trim().toLowerCase()))&&<p role="status">{tr("일치하는 경로가 없습니다.")}</p>}
      </div>
      <div className="row">
        <button onClick={()=>edit("folder")}><Plus size={14}/>{tr(" 폴더 추가")}</button>
        <button className="primary-i" onClick={()=>edit("create")}><Plus size={14}/>{tr(" 설비 추가")}</button>
      </div>
      <EdgeSetup {...{api,team,model,ask}}/>
    </article>
    <article className="asset-record">
      <div className="row"><h2>{hasAsset?selected.label:folder?.split("/").at(-1)||tr("전체 설비")}</h2>
        {hasAsset&&<button onClick={()=>edit("move")}>{tr("이름·위치 변경")}</button>}
        {canDelete&&<button disabled={busy} onClick={async()=>{if(await ask(tr("빈 폴더 삭제"),folder,tr("삭제"),true))save("unsRemoveFolder",{folder},()=>pick(""));}}>{tr("빈 폴더 삭제")}</button>}
      </div>
      <p className="uns-path">{path||tr("최상위")} {hasAsset&&" · "+selected.template}</p>
      {mode?<form key={mode+path} onSubmit={submit}>
        <b>{tr({create:"설비 추가",move:"이름·위치 변경",folder:"폴더 추가"}[mode])}</b>
        <label>{tr("위치")}<select name="prefix" defaultValue={options.some(e=>e.path===parentPath)?parentPath:currentParent&&mode==="folder"?selected.folder:""}>
          <option value="">{tr("최상위")}</option>{options.map(e=><option key={e.path}>{e.path}</option>)}
        </select></label>
        <label>{mode==="folder"?tr("폴더 경로"):tr("설비 표시 이름")}<input name="name" required maxLength={mode==="folder"?1024:128} defaultValue={mode==="move"?selected.label:""} placeholder={mode==="folder"?tr("1공장/조립/1라인"):tr("압축기 01")}/></label>
        {mode==="create"&&(model.templates.length?<label>{tr("설비 유형")}<select name="template">{model.templates.map(t=><option key={t.name}>{t.name}</option>)}</select></label>:
          <button type="button" onClick={()=>open(1)}>{tr("먼저 설비 템플릿 만들기")}</button>)}
        <div className="row"><button type="button" onClick={()=>edit("")}>{tr("취소")}</button>
          <button className="primary-i" disabled={busy||mode==="create"&&!model.templates.length}>{mode==="move"?tr("변경 저장"):mode==="folder"?tr("폴더 만들기"):tr("설비 만들기")}</button></div>
      </form>:!hasAsset?<>
        <p>{tr("공장과 라인을 폴더로 구분하고, 설비 추가에서 템플릿을 선택하세요.")}</p>
        {(tree.get(path)||[]).map(e=><button className="line" key={e.path} onClick={()=>focus(e)}>{e.path}</button>)}
      </>:<>
        <div className="row asset-tools">
          {[["속성 이력",6],["알람 설정",5],["서비스 보기",9],["계산식",4]].map(([label,i])=>
            <button key={i} onClick={()=>open(i,prop)}>{tr(label)}</button>)}
        </div>
        <div className="row live-head"><h3>{tr("실시간 속성")}</h3><small>{tr("정상 ")}{good} / {fields.length}</small></div>
        {!fields.length&&<p>{tr("설비 템플릿에 등록된 속성이 없습니다.")}</p>}
        <div className="scroll-i"><table><thead><tr><th>{tr("속성")}</th><th>{tr("현재값")}</th><th>{tr("품질")}</th><th>{tr("측정 시각")}</th><th>{tr("연결")}</th></tr></thead>
          <tbody>{fields.map(f=>{
            const r=readings.find(x=>x.property===f.name), b=model.bindings.find(x=>x.asset===asset&&x.property===f.name);
            return <tr key={f.name} data-current={prop===f.name}><td><button aria-pressed={prop===f.name} onClick={e=>{trigger.current=e.currentTarget;choose(f.name);setTag("");if(b)selectSource(b.source);}}>{f.name} <PanelRightOpen size={13}/></button></td>
              <td>{display(r?.value)} {f.unit}</td><td>{r?<Quality state={r.state}/>:"—"}</td>
              <td className="sample-time" title={r?.timestamp?new Date(r.timestamp).toLocaleString(locale()):""}>{r?.timestamp?new Date(r.timestamp).toLocaleTimeString(locale(),{hour12:false}):"—"}</td>
              <td>{f.computed?tr("계산식"):b?(isOutput.test(b.tag)?tr("UNS 출력"):b.tag):tr("미연결")}</td></tr>;
          })}</tbody></table></div>
        <small className="inspect-hint">{tr("속성명을 선택해 태그와 Node-RED 연결을 설정하세요.")}</small>
        {!prop&&<details className="uns-map"><summary>{tr("외부 연동 정보")}</summary><label>{tr("설비 범위 키")}<input readOnly value={asset} onFocus={e=>e.target.select()}/></label></details>}
      </>}
    </article>
    {hasAsset&&!mode&&prop&&<article ref={panel} tabIndex={-1} className="inspector" aria-label={tr("속성 연결 상세")} key={asset+":"+prop} onKeyDown={e=>{if(e.key==="Escape")dismiss();}}>
      <div className="row"><h2>{prop}</h2><button aria-label={tr("속성 상세 닫기")} onClick={dismiss}><X size={16}/></button></div>
      <div className="row inspect-value"><strong>{display(selectedReading?.value)} {fields.find(f=>f.name===prop)?.unit}</strong>{selectedReading&&<Quality state={selectedReading.state}/>}</div>
      {selectedReading?.timestamp>0&&<time dateTime={new Date(selectedReading.timestamp).toISOString()}>{tr("측정 ")}{new Date(selectedReading.timestamp).toLocaleString(locale())}</time>}
      <div className="uns-map">
          <b className="uns-path">{path}/{prop}</b>
          {fields.find(f=>f.name===prop)?.computed?<p>{tr("계산식에서 입력을 관리하세요.")}</p>:binding?<div>
            <p>{model.sources.find(s=>s.id===binding.source)?.name} · {isOutput.test(binding.tag)?tr("UNS 출력"):binding.tag}</p>
            {isOutput.test(binding.tag)&&<ExportNode binding={binding} path={path+"/"+prop}/>}
            <button onClick={()=>open(3,prop)}>{tr("상세 연결 설정")}</button>
          </div>:!model.sources.length?<button onClick={()=>open(0)}>{tr("데이터 소스 등록")}</button>:<>
            <div className="row">
              <label>{tr("수집원")}<select value={source} onChange={e=>{selectSource(e.target.value);setTag("");}}>{model.sources.map(s=><option key={s.id} value={s.id}>{s.name}{!s.enabled?tr(" · 중지"):""}</option>)}</select></label>
              <label>{tr("수집 태그")}<input list="uns-tags" placeholder={tr("태그 선택 또는 입력")} value={tagInput} onChange={e=>setTag(e.target.value)}/></label>
              <datalist id="uns-tags">{rows.map(r=><option key={r.tag} value={r.tag}/>)}</datalist>
              <button className="primary-i" disabled={busy||!enabled||!tagInput.trim()} onClick={()=>save("bind",{asset,property:prop,source,tag:tagInput.trim(),scale:1,offset:0})}>{tr("태그 연결")}</button>
            </div>
            <p>{tr("태그를 직접 보내려면 ")}<button disabled={busy||!enabled} onClick={()=>save("unsBind",{asset,property:prop,source})}>{tr("UNS 출력 만들기")}</button></p>
          </>}
        </div>
        {prop&&(binding||fields.some(f=>f.name===prop&&f.computed))&&<details className="uns-map">
          <summary>{tr("MQTT 토픽 · Flow UNS In")}</summary>
          <code style={{display:"block",userSelect:"all",margin:"12px 0"}}>uns/v1/{team}/{path}/{prop}</code>
          {!uns?.enabled?<p>{tr("엔진의 UNS 발행 설정과 브로커 읽기 권한을 확인하세요.")}</p>:
            <ExportNode path={path+"/"+prop} topic={"uns/v1/"+team+"/"+path+"/"+prop} uid={selected.uid} property={prop}/>}
        </details>}
        <details style={{marginTop:14}}><summary>{tr("외부 연동 정보")}</summary>
          <p>{tr("설비 범위에 입력할 고정 키와 선택한 속성의 조회 경로입니다.")}</p>
          <label>{tr("설비 범위 키")}<input readOnly value={asset} onFocus={e=>e.target.select()}/></label>
          {prop&&<label>{tr("UNS 조회 경로")}<input readOnly value={path+"/"+prop} onFocus={e=>e.target.select()}/></label>}
        </details>
    </article>}
  </div>;
}

function EdgeSetup({api,team,model,ask}){
  const [data,set]=useState(null),[id,pick]=useState(""),[message,notify]=useState(""),[busy,lock]=useState(false);
  const d=data?.devices.find(x=>x.id===id);
  async function load(){
    const info=await api("uns-edge",{team,action:"list"});
    set(info);pick(info.devices.some(x=>x.id===id)?id:info.devices[0]?.id||"");
  }
  async function apply(action,form){
    const fields=form&&new FormData(form);
    if(!d||busy)return;
    if(!await ask(action==="assign"?tr("Edge 자동 연결 지정"):tr("Edge 자동 연결 해제"),
        d.name+tr(" · 다음 배포부터 적용됩니다. ")+(fields?.has("read")?tr("이 장치에 팀 전체 수신 경로를 전달합니다."):tr("브로커 계정의 권한은 별도로 관리하세요.")),tr("확인")))return;
    lock(true);
    try{
      await api("uns-edge",{action,team,id,expected:d.link?.revision||"",source:fields?.get("source"),read:fields?.has("read")});
      await load();notify(tr("저장했습니다. 다음 배포 또는 중지 후 시작할 때 적용됩니다."));
    }catch(e){notify(e.message);}
    finally{lock(false);}
  }
  return <details className="strip-i" onToggle={e=>{
    if(e.currentTarget.open){notify("");load().catch(e=>notify(e.message));}
  }}>
    <summary>{tr("Edge 자동 연결")}</summary>
    {data&&(!data.configured?<p>{tr("관리 서버의 산업 MQTT 주소와 수집원 키 폴더 설정이 필요합니다.")}</p>:
      !data.devices.length?<p>{tr("인증서 등록과 승인이 완료된 장치가 없습니다.")}</p>:<>
        <label>{tr("승인 장치")}<select disabled={busy} value={id} onChange={e=>{pick(e.target.value);notify("");}}>
          {data.devices.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        {d&&<form key={id+(d.link?.revision||"")} onSubmit={e=>{e.preventDefault();apply("assign",e.currentTarget);}}>
          <label>{tr("Edge 수집원")}<select required name="source" defaultValue={d.link?.source||""}>
            <option value="">{tr("수집원 선택")}</option>
            {model.sources.filter(s=>s.enabled).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
          </select></label>
          <label style={{display:"flex"}}><input style={{width:"auto",minHeight:0}} type="checkbox" name="read" defaultChecked={d.link?.read}/>{tr("팀 UNS 수신 목록 포함")}</label>
          <small>{tr("수신하려면 브로커에서도 팀별 읽기 권한을 부여하세요.")}</small>
          <button className="primary-i" disabled={busy}>{tr("자동 연결 저장")}</button>
          {d.link&&<button disabled={busy} type="button" onClick={()=>apply("remove")}>{tr("자동 연결 해제")}</button>}
        </form>}
      </>)}
    {message&&<p role="status">{tr(message)}</p>}
  </details>;
}
