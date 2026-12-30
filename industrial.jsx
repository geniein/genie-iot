import { tr, locale } from "./i18n.mjs";
import {views,modeling} from "./workspace-nav";
import {RefreshCw,ChevronRight,Plus,ArrowLeft} from "lucide-react";
import {Explorer,namespace} from "./uns";
import React, {useEffect, useState} from "react";
import {useAsk} from "./dialogs";
import "./industrial.css";

const blank = () => ({name:"",type:"NUMBER",unit:""});
const states = {CALC_ERROR:"계산 오류",UNBOUND:"미연결",DISABLED:"수집 중지",WAITING:"수신 대기",TYPE_ERROR:"형식 오류",STALE:"갱신 지연",GOOD:"정상",BAD:"불량",UNCERTAIN:"불확실"};
const time = n => n ? new Date(n).toLocaleString(locale()) : "—";
const value = v => v == null ? "—" : String(v);
function Quality({state}) {
  return <span className={state==="GOOD"?"good-i":"warn-i"}>{tr(states[state])}</span>;
}
function Fields({fields,set}) {
  return fields.map((f,i)=>{
    const change = patch => set(fields.map((item,n)=>n===i?{...item,...patch}:item));
    return <div className="field-i" key={i}>
      <label>{tr("속성명")}<input required value={f.name} placeholder={tr("온도")} onChange={e=>change({name:e.target.value})}/></label>
      <label>{tr("형식")}<select value={f.type} onChange={e=>change({type:e.target.value})}>
        <option value="NUMBER">{tr("숫자")}</option><option value="BOOLEAN">{tr("참·거짓")}</option><option value="TEXT">{tr("문자")}</option>
      </select></label>
      <label>{tr("단위")}<input maxLength={24} placeholder="℃" value={f.unit} onChange={e=>change({unit:e.target.value})}/></label>
      <button type="button" aria-label={tr("속성 제거")}  onClick={()=>set(fields.filter((_,n)=>i!==n))}>×</button>
    </div>;
  });
}
export function Industrial({team,api,tab,changeTab}) {
  const ask = useAsk();
  const [snapshot,show]=useState(null);
  const [source,pickSource]=useState(""), [asset,pickAsset]=useState("");
  const [query,search]=useState(""), [after,page]=useState("");
  const [fields,setFields]=useState([blank()]), [refresh,refreshNow]=useState(0);
  const [busy,lock]=useState(false), [error,fail]=useState(""), [notice,notify]=useState("");
  const [property,pickField]=useState("");
  const [jump,setJump]=useState(null);
  useEffect(()=>{if(jump&&tab!==jump.view)setJump(null);},[tab,jump]);
  const [draft,setDraft]=useState(false),[type,chooseType]=useState("");
  const model=snapshot?.model;
  const activeType=model?.templates.find(t=>t.name===type)||model?.templates[0];
  useEffect(()=>{notify("");setDraft(false);},[tab]);
  const localViews=modeling.includes(tab)?modeling:[9,11].includes(tab)?[9,11]:[];

  function openFromTree(tab,property){
    setJump({asset,property,view:tab});
    pickField(property||"");changeTab(tab);notify("");
  }
  const src=model?.sources.find(s=>s.id===source);
  const selected=model?.assets.find(a=>a.name===asset);
  const template=model?.templates.find(t=>t.name===selected?.template);
  const field=template?.fields.find(f=>f.name===property) || template?.fields[0];
  const bound=model?.bindings.find(b=>b.asset===asset && b.property===field?.name && b.source===source);
  const rows=snapshot?.source===source ? snapshot.page.rows : [];
  function selectSource(id){pickSource(id);search("");page("");}
  function selectAsset(name){pickAsset(name);pickField("");}
  useEffect(()=>{
    if(busy)return;
    let active=true,timer;
    async function load(){
      try {
        const s=await api("industrial",{team,action:"view",source,asset,query:tab===0?query:"",after:tab===0?after:""});
        if(!active)return;
        show({...s,source,asset});fail("");
        if(source&&!s.model.sources.some(x=>x.id===source))selectSource("");
        else if(!source&&s.model.sources.length)pickSource(s.model.sources[0].id);
        if(!asset && s.model.assets.length) pickAsset(s.model.assets[0].name);
      } catch(e) {if(active) fail(e.message);}
      if(active)timer=setTimeout(load,3000);
    }
    load();
    return ()=>{active=false;clearTimeout(timer);};
  },[team,source,asset,query,after,refresh,busy,tab]);
  async function save(action,params,done){
    if(busy)return;
    lock(true);notify("");
    try{
      const next=await api("industrial",{team,action,revision:model.revision,...params});
      done?.(next);
      notify(action==="previewAssets"?"":action==="remote"?tr("요청 접수 · ")+next.requestId:action==="invoke"?tr("서비스를 호출했습니다."):tr("설정을 저장했습니다."));
    }catch(e){notify(e.message);}
    finally{lock(false);}
  }
  async function remove(action,params,name,done){
    if(await ask(name+tr(" 삭제"),tr("설정을 삭제합니다. 설비를 삭제하면 연결한 속성도 해제됩니다."),tr("삭제"),true))
      save(action,params,done);
  }
  const sourcePicker=<label>{tr("데이터 소스")}<select value={source} onChange={e=>selectSource(e.target.value)}>
    {model?.sources.map(s=><option value={s.id} key={s.id}>{s.name}{!s.enabled?tr(" · 중지"):""}</option>)}
  </select></label>;
  const paths=model?namespace(model).paths:null;
  const assetPicker=<label>{tr("설비 선택")}<select value={asset} onChange={e=>selectAsset(e.target.value)}>
    {model?.assets.map(a=><option key={a.name} value={a.name}>{paths.get(a.name)}</option>)}
  </select></label>;
  return <div className="industrial workbench" data-view={tab}>
    <div className="task-head">
      <div className="task-tools">
        {localViews.length>0?<div className="view-switch">{localViews.map(i=>
          <button key={i} aria-pressed={i===tab} onClick={()=>{setJump(null);changeTab(i);}}>{i===9?tr("서비스 설정"):tr(views[i])}</button>)}</div>:
          <span className="task-caption">{model?tr(({0:model.sources.length+tr("개 수집원"),13:model.assets.length+tr("대 설비 · ")+model.bindings.length+tr("개 속성 연결"),5:model.rules.length+tr("개 알람 규칙"),6:"원시 태그 및 설비 기록",7:"수집 및 저장 상태",12:"조회 및 실행 기록"})[tab]):tr("불러오는 중…")}</span>}
        <div className="task-state">
          {snapshot&&<details><summary className={snapshot.mqtt.state==="online"?"good-i":"warn-i"}>MQTT {tr({online:"연결됨",disabled:"미설정",offline:"연결 끊김"}[snapshot.mqtt.state])}</summary>
            <div>{tr("수신 대기 ")}{snapshot.queue.pending} / {snapshot.queue.capacity}{tr(" · 거부 ")}{snapshot.mqtt.rejected}{tr("건")}<br/>{tr("속성 발행 ")}{snapshot.mqtt.published??0}{tr("건 · 전송 누락 ")}{snapshot.mqtt.dropped??0}{tr("건")}<br/>{tr("데이터 소스 ")}{model.sources.length}{tr(" · 템플릿 ")}{model.templates.length}{tr(" · 계산 속성 ")}{model.formulas.length}<br/>{tr("3초마다 갱신")}</div></details>}
          <button aria-label={tr("새로고침")} title={tr("새로고침")} onClick={()=>refreshNow(n=>n+1)}><RefreshCw size={15}/></button>
        </div>
      </div>
      {jump&&tab!==13&&<button className="back-uns" onClick={()=>{changeTab(13);setJump(null);}}><ArrowLeft size={14}/>{tr(" UNS 탐색기로 돌아가기")}</button>}
      {snapshot?.metrics?.history.blocked && <p role="alert" className="warn-i">{tr("디스크 대기열에 기록할 수 없어 신규 수신을 거부합니다. 용량과 권한을 확인하세요.")}</p>}
      {snapshot?.metrics?.history.writingFailed && <p role="alert" className="warn-i">{tr("이력 저장 실패 · 재시도 중입니다. 대기 파일을 보존하세요.")}</p>}
      {snapshot?.alarms && Object.values(snapshot.alarms).some(s=>s.raised) &&
        <button className="warn-i" onClick={()=>changeTab(5)}>{tr("발생 중인 알람 ")}{Object.values(snapshot.alarms).filter(s=>s.raised).length}{tr("건")}</button>}
      {error && <p role="alert" className="warn-i">{tr(error)} {snapshot && tr("마지막 조회값을 표시합니다.")}</p>}
      {notice && <p role="status">{tr(notice)}</p>}
    </div>
    {model && tab===13 && <Explorer api={api} team={team} uns={snapshot.mqtt.uns} {...{model,selected,selectAsset,template,source,selectSource,rows,save,busy,Quality,ask}}
      readings={snapshot.asset===asset?snapshot.readings:[]} open={openFromTree}/>}
    {model && tab===12 && <AccessLog key={team} {...{api,team}}/>}
    {model && tab===11 && <Remote key={team} {...{api,team,asset,assetPicker,model,ask,save,busy,remove}}/>}
    {model && tab===8 && <Structure {...{model,asset,assetPicker,save,busy,remove,ask}}/>}
    {model && tab===9 && <Services key={asset} {...{model,asset,assetPicker,template,save,busy,remove}}/>}
    {model && tab===10 && <Versions {...{model,api,team,save,busy,ask}} reset={()=>selectAsset("")}/>}
    {model && tab===5 && <AlarmRules initial={jump?.asset===asset?jump.property:null} key={asset} {...{model,asset,assetPicker,save,busy,ask}} alarms={snapshot.alarms}/>}
    {model && tab===6 && <History initial={jump?.view===6?{asset:jump.asset,property:jump.property}:null} {...{model,team,api}}/>}
    {model && tab===7 && <><PathCheck key={model.revision} sources={model.sources} team={team} api={api}/><CollectionCheck paths={paths} team={team} api={api} revision={model.revision}/><Health snapshot={snapshot}/></>}
    {model && tab===0 && <div className="cols-i source-layout">
      <article><div className="row"><h2>{tr("수집원")}</h2><button onClick={()=>setDraft(true)}><Plus size={14}/>{tr(" 소스 추가")}</button></div>
        <div className="record-list">{model.sources.map(s=><button key={s.id} aria-pressed={s.id===source&&!draft} onClick={()=>{selectSource(s.id);setDraft(false);}}>
          <span>{s.name}</span><small>{s.enabled?tr("사용"):tr("중지")}</small></button>)}</div>
        {(draft||!src)&&<div><h3>{tr("데이터 소스 등록")}</h3>
        <form onSubmit={e=>{e.preventDefault();const form=e.currentTarget;const f=new FormData(form);
          save("source",{name:f.get("name").trim(),staleMs:Number(f.get("seconds"))*1000},next=>{form.reset();setDraft(false);selectSource(next.sources.at(-1).id);});}}>
          <label>{tr("소스 이름")}<input name="name" required placeholder={tr("생산 1라인 PLC")}/></label>
          <label>{tr("갱신 지연 기준(초)")}<input name="seconds" type="number" min="1" max="86400" defaultValue="60" required/></label>
          <button className="primary-i" disabled={busy}>{tr("소스 등록")}</button>
        </form>
        <small>{tr("발급한 소스 ID를 MQTT 사용자명으로 등록하고 지정된 토픽에만 발행 권한을 부여하세요.")}</small>{src&&<button onClick={()=>setDraft(false)}>{tr("취소")}</button>}</div>}
      </article>
      <article><h2>{tr("실시간 태그")}</h2>
        {!src ? <p>{tr("소스를 등록하면 연결할 MQTT 토픽이 표시됩니다.")}</p> : <>
          <div className="row">{sourcePicker}
            <button disabled={busy} onClick={()=>save("toggle",{source,enabled:!src.enabled})}>{src.enabled?tr("수집 중지"):tr("수집 재개")}</button>
            <button disabled={busy} onClick={()=>remove("removeSource",{source},src.name,()=>selectSource(""))}>{tr("소스 삭제")}</button>
          </div>
          <p className="strip-i">{tr("MQTT 토픽 · 갱신 지연 ")}{src.staleMs/1000}{tr("초")}<code>flow/v1/{source}/telemetry</code></p>
          <input aria-label={tr("태그 검색")} placeholder={tr("태그 이름 검색")} value={query} onChange={e=>{search(e.target.value);page("");}}/>
          <div className="scroll-i"><table><thead><tr><th>{tr("태그")}</th><th>{tr("원본 값")}</th><th>{tr("품질")}</th><th>{tr("측정 시각")}</th></tr></thead>
          <tbody>{rows.map(r=><tr key={r.tag}><td>{r.tag}</td><td>{value(r.sample.value)}</td><td><Quality state={r.sample.quality}/>{r.stale && tr(" · 지연")}</td><td>{time(r.sample.timestamp)}</td></tr>)}</tbody></table></div>
          {!rows.length && <p>{query?tr("일치하는 태그가 없습니다."):tr("수신한 태그가 없습니다.")}</p>}
          {after && <button onClick={()=>page("")}>{tr("처음으로")}</button>}
          {snapshot.page.more && rows.length>0 && <button onClick={()=>page(rows.at(-1).tag)}>{tr("다음 100개")}</button>}
        </>}
      </article>
    </div>}
    {model && tab===1 && <div className="cols-i type-layout">
      <article><div className="row"><h2>{tr("템플릿")}</h2><button onClick={()=>setDraft(true)}><Plus size={14}/>{tr(" 새 템플릿")}</button></div>
        <div className="record-list">{model.templates.map(t=><button key={t.name} aria-pressed={!draft&&t===activeType} onClick={()=>{chooseType(t.name);setDraft(false);}}>
          <b>{t.name}</b><small>{tr("속성 ")}{t.fields.length}</small><ChevronRight size={15}/></button>)}</div>
        {!activeType&&<p>{tr("같은 종류의 설비가 공유할 속성과 단위를 정의하세요.")}</p>}
      </article>
      {draft||!activeType?<article><div className="row"><h2>{tr("공통 속성 정의")}</h2>{activeType&&<button onClick={()=>setDraft(false)}>{tr("취소")}</button>}</div>
        <form onSubmit={e=>{e.preventDefault();const form=e.currentTarget;const data=new FormData(form);save("template",{name:data.get("name").trim(),parent:data.get("parent")||null,shapes:data.getAll("shape"),fields},next=>{form.reset();setFields([blank()]);chooseType(next.templates.at(-1).name);setDraft(false);});}}>
          <label>{tr("템플릿 이름")}<input name="name" placeholder={tr("공기압축기")} required/></label>
          <label>{tr("상위 템플릿")}<select name="parent"><option value="">{tr("없음")}</option>{model.templates.map(t=><option key={t.name}>{t.name}</option>)}</select></label>
          {model.catalog.shapes.map(s=><label className="row" key={s.name}><input type="checkbox" name="shape" value={s.name}/>{tr("공통 모듈 · ")}{s.name}</label>)}
          <small>{tr("상속 속성만 사용하려면 아래 빈 속성을 ×로 제거하세요.")}</small>
          <Fields fields={fields} set={setFields}/>
          <button type="button" disabled={fields.length>=100} onClick={()=>setFields([...fields,blank()])}>{tr("＋ 속성 추가")}</button>
          <button disabled={busy} className="primary-i">{tr("템플릿 등록")}</button>
        </form>
      </article>:<article>
        <div className="row"><h2>{activeType.name}</h2><button disabled={busy||model.assets.some(a=>a.template===activeType.name)} onClick={()=>remove("removeTemplate",{template:activeType.name},activeType.name)}>{tr("템플릿 삭제")}</button></div>
        <p>{tr("적용 설비 ")}{model.assets.filter(a=>a.template===activeType.name).length}{tr("대 · 속성 ")}{activeType.fields.length}{tr("개")}</p>
        {(activeType.parent||activeType.shapes.length>0)&&<p>{tr("상속 및 공통 모듈　")}{[activeType.parent,...activeType.shapes].filter(Boolean).join(" · ")}</p>}
        <div className="scroll-i"><table><thead><tr><th>{tr("속성명")}</th><th>{tr("형식")}</th><th>{tr("단위")}</th></tr></thead>
        <tbody>{activeType.fields.map(f=><tr key={f.name}><td>{f.name}</td><td>{tr({BOOLEAN:"참·거짓",NUMBER:"숫자",TEXT:"문자"}[f.type])}</td><td>{f.unit||"—"}</td></tr>)}</tbody></table></div>
        <Assigned key={activeType.name} assets={model.assets.filter(a=>a.template===activeType.name)} paths={paths}
          visit={name=>{selectAsset(name);changeTab(13);}}/>
      </article>}
    </div>}
    {model && tab===2 && <div className="cols-i">
      <article><h2>{tr("설비 추가")}</h2>
        {!model.templates.length?<p>{tr("먼저 설비 템플릿을 등록하세요.")}</p>:<form onSubmit={e=>{e.preventDefault();const form=e.currentTarget;const f=new FormData(form);
          const name=f.get("name").trim();save("asset",{name,template:f.get("template")},()=>{form.reset();selectAsset(name);});}}>
          <label>{tr("설비 이름")}<input name="name" required placeholder="Compressor-001"/></label>
          <label>{tr("적용 템플릿")}<select name="template" defaultValue={activeType?.name}>{model.templates.map(t=><option key={t.name}>{t.name}</option>)}</select></label>
          <button disabled={busy} className="primary-i">{tr("설비 저장")}</button>
        </form>}
        {!!model.templates.length && <AssetBatch key={team} {...{save,busy,selectAsset}} revision={model.revision}/>}
      </article>
      <article><h2>{tr("등록 설비")}</h2>
        {model.assets.map(a=><div className="row line" key={a.name}>
          <b>{paths.get(a.name)}</b><small>{a.template}</small>
          <button onClick={()=>{selectAsset(a.name);changeTab(3);}}>{tr("속성 보기")}</button>
          <button disabled={busy} onClick={()=>remove("removeAsset",{asset:a.name},paths.get(a.name),()=>selectAsset(""))}>{tr("삭제")}</button>
        </div>)}
      </article>
    </div>}
    {model && tab===4 && <Calculations key={asset} {...{model,asset,assetPicker,busy,save,ask}}
      readings={snapshot.asset===asset?snapshot.readings:[]}/>}
    {model && tab===3 && (!selected || !field ? <article>{tr("등록된 설비를 선택하세요.")}</article> :
      <div className="cols-i">
        <article><h2>{tr("태그 연결")}</h2>
          {assetPicker}
          {src && <Discover key={JSON.stringify([team,asset,source,model.revision])} {...{team,api,asset,source,save,busy}}/>}
          {!src ? <p>{tr("먼저 소스를 등록하세요.")}</p> :
          <form key={JSON.stringify([asset,field.name,source,bound])} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
            save("bind",{asset,property:field.name,source,destination:f.get("destination")||null,tag:f.get("tag").trim(),scale:Number(f.get("scale")??1),offset:Number(f.get("offset")??0),deadband:Number(f.get("deadband")??0)});}}>
            <label>{tr("설비 속성")}<select value={field.name} onChange={e=>{pickField(e.target.value);}}>
              {template.fields.map(f=><option value={f.name} key={f.name}>{f.name} · {f.type} {f.unit}</option>)}
            </select></label>
            {sourcePicker}
            <label>{tr("원본 태그")}<input required list="source-tags" name="tag" defaultValue={bound?.tag||""} placeholder="D100"/></label>
            <datalist id="source-tags">{rows.map(r=><option key={r.tag} value={r.tag}/>)}</datalist>
            {field.type==="NUMBER" && <div className="row">
              <label>{tr("배율")}<input name="scale" required type="number" step="any" defaultValue={bound?.scale??1}/></label>
              <label>{tr("이력 최소 변화량")}<input name="deadband" type="number" min="0" step="any" defaultValue={bound?.deadband??0}/></label>
              <label>{tr("보정값")}<input name="offset" required type="number" step="any" defaultValue={bound?.offset??0}/></label>
            </div>}
            <label>{tr("속성 전송 대상")}<select name="destination" defaultValue={bound?.destination||""}>
              <option value="">{tr("전송 안 함")}</option>
              {model.sources.map(s=><option key={s.id} value={s.id} disabled={!s.enabled}>{s.name}{!s.enabled?tr(" · 중지"):""}</option>)}
            </select></label>
            <small>{tr("같은 속성에 다시 저장하면 기존 연결을 교체합니다.")}</small>
            <button className="primary-i" disabled={busy||!src.enabled}>{tr("연결 저장")}</button>
          </form>}
        </article>
        <article><h2>{paths.get(asset)}{tr(" · 속성 현재값")}</h2>
          {snapshot.asset===asset && snapshot.readings.map(r=>{
            const b=model.bindings.find(x=>x.asset===asset && x.property===r.property);
            const f=template.fields.find(x=>x.name===r.property) || model.formulas?.find(x=>x.asset===asset && x.property===r.property);
            return <div className="line" key={r.property}>
              <div className="row"><b>{r.property}</b><strong>{value(r.value)} {f?.unit}</strong><Quality state={r.state}/></div>
              {b && <><p>{model.sources.find(s=>s.id===b.source)?.name} · {b.tag} {f?.type==="NUMBER" && "× "+b.scale+" + "+b.offset}</p>
              {b.destination && <p className="strip-i">{tr("수신처 · ")}{model.sources.find(s=>s.id===b.destination)?.name}
                <code>flow/v1/{b.destination}/properties</code></p>}
              <div className="row"><small>{time(r.timestamp)}</small>
                <button onClick={()=>{pickField(r.property);selectSource(b.source);}}>{tr("연결 편집")}</button>
                <button disabled={busy} onClick={async()=>{if(await ask(tr("속성 연결 해제"),r.property+tr("의 연결을 해제합니다."),tr("해제"),true))save("unbind",{asset,property:r.property});}}>{tr("연결 해제")}</button>
              </div></>}
            </div>;
          })}
        </article>
      </div>)}
  </div>;
}

const letter = i => "ABCDEFGH"[i];
const inputKey = x => JSON.stringify([x.asset,x.property]);

function Calculations({model,asset,assetPicker,readings,busy,save,ask}) {
  const [editing,edit]=useState(null);
  const [slots,setSlots]=useState([""]);
  const formulas=(model.formulas||[]).filter(f=>f.asset===asset);
  const options=model.bindings.filter(b=>{
    const a=model.assets.find(x=>x.name===b.asset);
    return model.templates.find(t=>t.name===a?.template)?.fields.some(f=>f.name===b.property && f.type==="NUMBER");
  }).concat(model.formulas.filter(f=>f.asset!==asset||f.property!==editing?.property));
  const reset=()=>{edit(null);setSlots([""]);};
  if (!asset) return <article>{tr("설비를 등록한 뒤 계산 속성을 추가하세요.")}</article>;
  function submit(e) {
    e.preventDefault();
    const form=e.currentTarget;
    const data=new FormData(form);
    const formula={asset, property:data.get("name").trim(), unit:data.get("unit").trim(),
      expression:data.get("expression").trim(),destination:data.get("destination")||null,
      inputs:slots.map(s=>{const [asset,property]=JSON.parse(s);return {asset,property};})};
    save(editing?"editFormula":"formula",{formula},()=>{form.reset();reset();});
  }
  return <div className="cols-i">
    <article>
      <h2>{editing?tr("계산식 수정"):tr("계산 속성 추가")}</h2>
      {assetPicker}
      {!options.length ? <p>{tr("속성 연결에서 숫자 속성에 태그를 먼저 연결하세요.")}</p> :
        <form key={editing?.property||""} onSubmit={submit}>
          <div className="row">
            <label>{tr("계산 속성명")}<input name="name" required maxLength={128} placeholder={tr("평균 온도")} defaultValue={editing?.property} readOnly={!!editing}/></label>
            <label>{tr("결과 단위")}<input name="unit" maxLength={24} placeholder="℃" defaultValue={editing?.unit}/></label>
          </div>
          {slots.map((slot,i)=><label key={i}>{tr("입력 ")}{letter(i)}
            <select aria-label={tr("입력 ")+letter(i)} required value={slot} onChange={e=>setSlots(slots.map((s,j)=>i===j?e.target.value:s))}>
              <option value="">{tr("설비와 숫자 속성 선택")}</option>
              {options.map(o=><option key={inputKey(o)} value={inputKey(o)}>{namespace(model).paths.get(o.asset)} · {o.property}</option>)}
            </select>
          </label>)}
          <div className="row">
            <button type="button" disabled={slots.length===8} onClick={()=>setSlots([...slots,""])}>{tr("입력 추가")}</button>
            <button type="button" disabled={slots.length===1} onClick={()=>setSlots(slots.slice(0,-1))}>{tr("마지막 입력 제거")}</button>
          </div>
          <label>{tr("계산식")}<input required name="expression" maxLength={256} placeholder="(A + B) / 2" defaultValue={editing?.expression}/></label>
          <small>{tr("입력 A~H, 숫자, 괄호와 + − × ÷ 기호를 사용합니다. 곱셈과 나눗셈은 * 와 / 로 입력하세요.")}</small>
          <label>{tr("계산값 전송 대상")}<select name="destination" defaultValue={editing?.destination||""}>
            <option value="">{tr("전송 안 함")}</option>
            {model.sources.map(s=><option key={s.id} value={s.id} disabled={!s.enabled}>{s.name}</option>)}
          </select></label>
          <button className="primary-i" disabled={busy}>{tr("계산식 저장")}</button>
          {editing && <button type="button" onClick={reset}>{tr("수정 취소")}</button>}
        </form>}
    </article>
    <article>
      <h2>{namespace(model).paths.get(asset)}{tr(" · 계산 결과")}</h2>
      {!formulas.length && <p>{tr("여러 설비의 온도 평균이나 압력 차이를 계산해 이 설비의 속성으로 저장할 수 있습니다.")}</p>}
      {formulas.map(f=>{
        const r=readings.find(x=>x.property===f.property);
        return <div key={f.property} className="line">
          <div className="row"><b>{f.property}</b><strong>{value(r?.value)} {f.unit}</strong><Quality state={r?.state||"WAITING"}/></div>
          <div className="strip-i"><code>{f.expression}</code>
            {f.inputs.map((x,i)=><p key={i}>{letter(i)} = {namespace(model).paths.get(x.asset)} · {x.property}</p>)}
          </div>
          <p><small>{tr("최근 입력 ")}{time(r?.timestamp)} · {model.sources.find(s=>s.id===f.destination)?.name||tr("전송 안 함")}</small></p>
          <div className="row">
            <button disabled={busy} onClick={()=>{edit(f);setSlots(f.inputs.map(inputKey));}}>{tr("계산식 수정")}</button>
            <button disabled={busy} onClick={async()=>{
              if(await ask(tr("계산 속성 삭제"),f.property+tr("의 계산과 전송을 중지합니다."),tr("삭제"),true))
                save("removeFormula",{asset,property:f.property},reset);
            }}>{tr("계산식 삭제")}</button>
          </div>
        </div>;
      })}
    </article>
  </div>;
}

function AlarmRules({asset,model,assetPicker,alarms,save,busy,ask,initial}) {
  const template=model.assets.find(a=>a.name===asset)?.template;
  const bound=model.bindings.filter(b=>b.asset===asset).map(b=>b.property);
  const choices=[
    ...(model.templates.find(t=>t.name===template)?.fields||[]).filter(f=>f.type==="NUMBER" && bound.includes(f.name)),
    ...model.formulas.filter(f=>f.asset===asset)
  ];
  const [direction,change]=useState("HIGH");
  const [filter,showRules]=useState("전체");
  const matches=r=>filter==="전체"|| (filter==="발생 중"?alarms[r.id].raised:r.asset===asset);
  function add(e) {
    e.preventDefault();
    const form=e.currentTarget;
    const data=Object.fromEntries(new FormData(form));
    const rule={...data,asset,direction,delay:+data.delay,threshold:+data.threshold,reset:+data.reset};
    save("alarm",{rule},()=>form.reset());
  }
  return <div className="cols-i">
    <article>
      <h2>{tr("알람 추가")}</h2>{assetPicker}
      {!choices.length?<p>{tr("숫자 태그를 연결하거나 계산 속성을 등록하세요.")}</p>:
        <form onSubmit={add}>
          <label>{tr("알람 이름")}<input required name="name" maxLength={128} placeholder={tr("토출 온도 높음")}/></label>
          <label>{tr("감시 속성")}<select name="property" defaultValue={initial||undefined}>{choices.map(f=><option key={f.property||f.name} value={f.property||f.name}>{f.property||f.name} {f.unit}</option>)}</select></label>
          <div className="row">
            <label>{tr("발생 조건")}<select value={direction} onChange={e=>change(e.target.value)}><option value="HIGH">{tr("초과")}</option><option value="LOW">{tr("미만")}</option></select></label>
            <label>{tr("등급")}<select name="severity"><option value="WARNING">{tr("경고")}</option><option value="CRITICAL">{tr("심각")}</option></select></label>
          </div>
          <div className="row">
            <label>{tr("발생 기준")}<input required type="number" name="threshold" step="any"/></label>
            <label>{tr("복귀 기준")}<input required type="number" name="reset" step="any"/></label>
          </div>
          <small>{tr("복귀 기준은 발생 기준과 같거나 ")}{direction==="HIGH"?tr("낮게"):tr("높게")}{tr(" 설정합니다.")}</small>
          <label>{tr("지속 시간(초)")}<input required type="number" name="delay" min="0" max="86400" defaultValue="10"/></label>
          <button className="primary-i" disabled={busy}>{tr("알람 등록")}</button>
        </form>}
    </article>
    <article>
      <h2>{tr("팀 알람 현황")}</h2>
      <small>{tr("확인은 담당자의 확인 기록입니다. 정상 품질의 측정값이 복귀 기준에 도달하면 자동 해제됩니다.")}</small>
      {!model.rules.length && <p>{tr("등록한 알람이 없습니다.")}</p>}
      {model.rules.length>0&&<div className="alarm-filter">{["전체","발생 중","선택 설비"].map(v=>
        <button key={v} aria-pressed={filter===v} onClick={()=>showRules(v)}>{tr(v)}</button>)}</div>}
      {model.rules.length>0&&!model.rules.some(matches)&&<p>{tr("조건에 맞는 알람이 없습니다.")}</p>}
      {model.rules.filter(matches).sort((a,b)=>alarms[b.id].raised-alarms[a.id].raised).map(r=>{
        const s=alarms[r.id],high=r.direction==="HIGH";
        return <div className={s.raised?"line raised":"line"} key={r.id}>
          <div className="row"><b>{r.name}</b><small>{r.severity==="CRITICAL"?tr("심각"):tr("경고")}</small>
          <strong className={s.raised?"warn-i":""}>{s.raised?(s.acknowledged?tr("확인됨 · 발생 중"):tr("미확인 · 발생 중")):s.since?tr("발생 대기"):s.quality==="GOOD"?tr("정상"):tr("판정 보류")}</strong></div>
          <p>{namespace(model).paths.get(r.asset)} · {r.property} {high?">":"<"} {r.threshold} · {r.delay}{tr("초 지속 · 복귀 ")}{high?"≤":"≥"} {r.reset}</p>
          <div className="row"><Quality state={s.quality}/>
            {!!s.raised && <small>{tr("발생 ")}{time(s.raised)}</small>}
            {!!s.acknowledged && <small>{tr("확인 ")}{time(s.acknowledged)}</small>}
            {s.raised>0 && !s.acknowledged && <button disabled={busy} onClick={()=>save("ack",{ruleId:r.id,raised:s.raised})}>{tr("알람 확인")}</button>}
            {!s.raised && <button disabled={busy} onClick={async()=>{if(await ask(tr("알람 삭제"),r.name+tr(" 감시를 중지합니다. 기존 이벤트 기록은 유지됩니다."),tr("삭제"),true))save("removeAlarm",{ruleId:r.id});}}>{tr("알람 삭제")}</button>}
          </div>
        </div>;
      })}
    </article>
  </div>;
}

function History({model,team,api,initial}) {
  const [kind,setKind]=useState("PROPERTY"),[rows,setRows]=useState([]),[error,fail]=useState("");
  const [filter,change]=useState(()=>({from:Date.now()-3600000,...initial})),[loading,setLoading]=useState(false);
  useEffect(()=>{
    let live=true; setLoading(true);fail("");setRows([]);
    api("industrial",{action:filter.interval?"aggregate":"history",team,kind,...filter})
      .then(data=>{if(live)setRows(data);}).catch(e=>{if(live)fail(e.message);})
      .finally(()=>{if(live)setLoading(false);});
    return ()=>{live=false;};
  },[team,kind,filter]);
  const names={RAISE:"발생",CLEAR:"복귀",ACK:"확인"};
  return <article>
    <h2>{tr("이력 조회")}</h2>
    <form onSubmit={e=>{
      e.preventDefault();
      const {asset,property,hours,interval}=Object.fromEntries(new FormData(e.currentTarget));
      const until=Date.now();
      setRows([]);
      change({asset,property:property.trim(),interval:Number(interval)||null,until,from:until-Number(hours)*3600000});
    }}>
      <div className="row">
        <label>{tr("기록 종류")}<select value={kind} onChange={e=>{setRows([]);setKind(e.target.value);change({from:Date.now()-3600000});}}>
          <option value="PROPERTY">{tr("설비 속성")}</option><option value="TAG">{tr("원본 태그")}</option><option value="EVENT">{tr("알람 이벤트")}</option><option value="SERVICE">{tr("서비스 호출")}</option><option value="NOTICE">{tr("구독 알림")}</option>
        </select></label>
        <label>{kind==="TAG"?tr("데이터 소스"):tr("설비")}<select name="asset" key={kind} defaultValue={kind==="PROPERTY"?initial?.asset:""}><option value="">{tr("전체")}</option>
          {(kind==="TAG"?model.sources:model.assets).map(x=><option key={x.name} value={kind==="TAG"?x.id:x.name}>{kind==="TAG"?x.name:namespace(model).paths.get(x.name)}</option>)}
        </select></label>
        <label>{tr("항목명")}<input key={kind} defaultValue={kind==="PROPERTY"?initial?.property:""} name="property" placeholder={tr("정확한 이름")}/></label>
        {kind==="PROPERTY" && <label>{tr("집계 단위")}<select name="interval"><option value="">{tr("개별 이력")}</option><option value="60000">{tr("1분")}</option><option value="3600000">{tr("1시간")}</option><option value="86400000">{tr("1일 (UTC)")}</option></select></label>}
        <label>{tr("조회 기간")}<select name="hours" key={kind}><option value="1">{tr("1시간")}</option><option value="24">{tr("24시간")}</option><option value="168">{tr("7일")}</option><option value="720">{tr("30일")}</option></select></label>
        <button className="primary-i" disabled={loading}>{tr("이력 조회")}</button>
      </div>
    </form>
    {filter.interval?<small>{tr("설비와 항목명을 지정하세요. 정상 숫자 기록 기준 · 분 단위는 24시간 이내로 조회하세요.")}</small>:<small>{tr("저장 순서 기준 최근 200건 · 필터를 변경한 뒤 조회를 누르세요.")}</small>}
    {error && <p role="alert">{tr(error)}</p>}
    {filter.interval?<div className="scroll-i"><table><thead><tr><th>{tr("구간 시작")}</th><th>{tr("정상 / 전체")}</th><th>{tr("최소")}</th><th>{tr("평균")}</th><th>{tr("최대")}</th></tr></thead>
      <tbody>{rows.map(r=><tr key={r.start}><td>{time(r.start)}</td><td>{r.good} / {r.samples}</td><td>{value(r.minimum)}</td><td>{value(r.average)}</td><td>{value(r.maximum)}</td></tr>)}</tbody></table></div>:<>
    {["TAG","PROPERTY"].includes(kind) && filter.asset && filter.property && <Trend rows={rows}/>}
    <div className="scroll-i"><table><thead><tr><th>{tr("측정·이벤트 시각")}</th><th>{tr("대상")}</th><th>{tr("항목")}</th><th>{tr("값")}</th><th>{tr("상태")}</th></tr></thead>
    <tbody>{rows.map(({cursor,row:r})=><tr key={cursor}>
      <td>{time(r.time)}</td><td>{kind==="TAG"?model.sources.find(s=>s.id===r.asset)?.name||r.asset:namespace(model).paths.get(r.asset)||r.asset}</td>
      <td>{r.property}{r.label && " · "+r.label}</td><td>{value(r.value)} {r.unit}</td>
      <td>{["EVENT","SERVICE","NOTICE"].includes(kind)?[names[r.quality]||"호출",kind==="NOTICE"&&r.rule,r.actor].filter(Boolean).join(" · "):<Quality state={r.quality}/>}</td>
    </tr>)}</tbody></table></div>
    </>}
    {!rows.length && !error && <p>{loading?tr("조회 중…"):tr("저장된 기록이 없습니다.")}</p>}
    {!filter.interval && rows.length===200 && <button onClick={()=>change({...filter,before:rows.at(-1).cursor})}>{tr("이전 기록")}</button>}
  </article>;
}

function Health({snapshot:{metrics:m,mqtt,queue,engine}}) {
  const h=m.history;
  const mib=n=>(n/1048576).toFixed(2)+" MiB";
  const items=[
    ["UNS 발행 · 누락",mqtt.uns?.enabled?mqtt.uns.published+" · "+mqtt.uns.dropped:"비활성"],
    ["활성 엔진",engine.slot+" · PID "+engine.pid],["MQTT 세션",mqtt.persistent?"지속":"일회성"],
    ["MQTT 연결 · 오류",mqtt.connections+" · "+mqtt.failures],["연결 재시도",time(mqtt.retryAt)],
    ["Java 가동",Math.floor(m.uptime/60000)+tr("분")],["힙 사용량",mib(m.heap)+" / "+mib(m.maxHeap)],
    ["태그",m.tags.tags+" / "+m.tags.capacity],["갱신 · 중복 제외",m.tags.updated+" · "+m.tags.ignored],
    ["수신 대기 · 거부",queue.pending+" · "+queue.refused],["최근 수신",time(m.tags.lastReceived)],
    ["DB 반영 행",h.committed],["보존 기간",h.retentionDays+tr("일")],["최근 저장",time(h.lastCommit)],
    ["디스크 대기",h.backlog+tr("배치")],["대기 공간",mib(h.bytes)+" / "+mib(h.limit)],["재시작 복구",h.recovered+tr("배치")],
    ["저장 재시도",h.retries],["알람 처리 오류",m.alarmErrors],["MQTT 발행 · 누락",mqtt.published+" · "+mqtt.dropped]
  ];
  return <article><h2>{tr("산업 데이터 엔진 · 전체 팀")}</h2>
    <p className={h.blocked||h.writingFailed?"warn-i":"good-i"}>{h.blocked?tr("수신 차단"):h.writingFailed?tr("저장 재시도 중"):tr("이력 저장 정상")}</p>
    <div className="health-grid">{items.map(([k,v])=><div key={k} className="strip-i"><small>{tr(k)}</small><p><b>{tr(v)}</b></p></div>)}</div>
    <small>{tr("누적 수치는 이번 Java 프로세스의 실행 기간 기준입니다. 알람 이벤트는 측정값 보존 기간과 별도로 유지됩니다.")}</small>
  </article>;
}

function Trend({rows}) {
  const points=rows.map(r=>r.row).filter(r=>typeof r.value==="number" && r.quality==="GOOD")
    .sort((a,b)=>a.time-b.time);
  if(points.length<2 || new Set(points.map(r=>r.unit)).size>1)return null;
  const values=points.map(r=>r.value);
  const lo=Math.min(...values),hi=Math.max(...values);
  const start=points[0].time,end=points.at(-1).time;
  const avg=values.reduce((total,v)=>total+v/values.length,0);
  const scale=Math.max(Math.abs(hi),Math.abs(lo))||1;
  const xy=points.map(r=>[6+788*(r.time-start)/Math.max(end-start,1),
    hi===lo?60:110-100*(r.value/scale-lo/scale)/(hi/scale-lo/scale)]);
  const unit=points[0].unit;
  return <div className="strip-i">
    <b>{points[0].property}{tr(" · 정상값 ")}{points.length}{tr("건")}</b>
    <p>{tr("최소 ")}{lo} {unit}{tr(" · 평균 ")}{Number(avg.toPrecision(6))} {unit}{tr(" · 최대 ")}{hi} {unit}</p>
    <svg viewBox="0 0 800 120" width="100%" role="img" aria-label={tr("현재 페이지의 정상 측정값 추이")}>
      <path d="M6 10 H794 M6 60 H794 M6 110 H794" stroke="currentColor" opacity=".12"/>
      {xy.map(([x,y],i)=><circle key={i} cx={x} cy={y} r="3" fill="var(--ui-success,#097661)">
        <title>{time(points[i].time)} · {points[i].value} {unit}</title>
      </circle>)}
    </svg>
    <small>{time(start)} ~ {time(end)}{tr(" · 현재 페이지 기준")}</small>
  </div>;
}

function submitValues(fn){
  return e=>{
    e.preventDefault();
    fn(Object.fromEntries(new FormData(e.currentTarget)),e.currentTarget);
  };
}

function Structure({model,asset,assetPicker,save,busy,remove,ask}){
  const [fields,set]=useState([blank()]);
  const {links,shapes}=model.catalog;
  const parents=new Map(links.filter(l=>l.relation==="PARENT").map(l=>[l.child,l.target]));
  const path=name=>namespace(model).paths.get(name).split("/").join(" › ");
  const current=model.templates.find(t=>t.name===model.assets.find(a=>a.name===asset)?.template);
  const compatible=model.templates.filter(t=>t!==current && current?.fields.every(f=>t.fields.some(x=>x.name===f.name&&x.type===f.type&&x.unit===f.unit)));
  return <div className="cols-i">
    <article><h2>{tr("설비 관계")}</h2>{assetPicker}
      <form onSubmit={submitValues(({target,relation})=>save("link",{link:{child:asset,target,relation:relation.trim()}}))}>
        <label>{tr("관계 이름")}<input name="relation" defaultValue="PARENT" required/></label>
        <small>{tr("PARENT는 상위 설비를 지정합니다. 다른 이름은 일반 관계로 저장합니다.")}</small>
        <label>{tr("대상 설비")}<select name="target" required>{model.assets.filter(a=>a.name!==asset).map(a=><option key={a.name} value={a.name}>{namespace(model).paths.get(a.name)}</option>)}</select></label>
        <button disabled={busy||!asset}>{tr("관계 추가")}</button>
      </form>
      {model.assets.map(a=><p key={a.name}>{path(a.name)} · {a.template}</p>)}
      {links.map(l=><div className="line row" key={JSON.stringify(l)}>{path(l.child)} → {path(l.target)} · {l.relation}
        <button disabled={busy} onClick={()=>remove("unlink",{link:l},"관계")}>{tr("해제")}</button></div>)}
      <h2>{tr("템플릿 이전")}</h2>
      <small>{tr("현재 속성의 이름, 형식, 단위를 모두 유지하는 템플릿만 표시합니다.")}</small>
      {compatible.map(t=><div className="line row" key={t.name}><b>{t.name}</b>{tr("추가 속성 ")}{t.fields.length-current.fields.length}{tr("개")}<button disabled={busy} onClick={async()=>{if(await ask(tr("템플릿 이전"),asset+" · "+current.name+" → "+t.name,tr("이전")))save("migrate",{asset,template:t.name});}}>{tr("이전")}</button></div>)}
      {!compatible.length && <p>{tr("이전 가능한 템플릿이 없습니다.")}</p>}
    </article>
    <article><h2>{tr("공통 속성 모듈")}</h2>
      <form onSubmit={submitValues(({name},form)=>save("shape",{name:name.trim(),fields},()=>{form.reset();set([blank()]);}))}>
        <label>{tr("모듈 이름")}<input name="name" required/></label>
        <Fields fields={fields} set={set}/>
        <button type="button" disabled={fields.length>=100} onClick={()=>set([...fields,blank()])}>{tr("＋ 속성 추가")}</button>
        <button disabled={busy||!fields.length}>{tr("모듈 등록")}</button>
      </form>
      {shapes.map(s=><div className="line" key={s.name}><b>{s.name}</b> · {s.fields.map(f=>f.name).join(", ")}
        <button disabled={busy||model.templates.some(t=>t.shapes.includes(s.name))} onClick={()=>remove("removeShape",{name:s.name},s.name)}>{tr("삭제")}</button></div>)}
    </article>
  </div>;
}

function Services({model,asset,assetPicker,template,save,busy,remove}){
  const [event,choose]=useState("RAISE"),[result,show]=useState(null);
  const services=model.catalog.services.filter(s=>s.asset===asset);
  const filters=(event==="SERVICE"?services:model.rules.filter(r=>r.asset===asset));
  const events={RAISE:"발생",CLEAR:"복귀",ACK:"확인",SERVICE:"서비스 호출"};
  const ops={READ:"값 조회",ABOVE:"기준 초과",BELOW:"기준 미만"};
  return <div className="cols-i">
    <article><h2>{tr("설비 서비스")}</h2>{assetPicker}
      <form onSubmit={submitValues(data=>save("service",{service:{...data,asset}}))}>
        <label>{tr("서비스 이름")}<input required name="name"/></label>
        <label>{tr("측정 속성")}<select name="property" required>{template?.fields.map(f=><option key={f.name}>{f.name}</option>)}</select></label>
        <label>{tr("연산")}<select name="operation">{Object.entries(ops).map(([k,v])=><option value={k} key={k}>{tr(v)}</option>)}</select></label>
        <button disabled={busy||!asset}>{tr("서비스 등록")}</button>
      </form>
      <small>{tr("정상 측정값만 호출할 수 있습니다. 비교 연산은 숫자 속성에만 적용됩니다.")}</small>
      {services.filter(s=>s.operation!=="REMOTE").map(s=><form className="line" key={s.name} onSubmit={submitValues(data=>{show(null);save("invoke",{name:s.name,argument:data.limit?Number(data.limit):null},r=>show({...r,name:s.name}));})}>
        <b>{s.name} · {s.property} · {tr(ops[s.operation])}</b>
        {s.operation!=="READ" && <label>{tr("비교 기준")}<input name="limit" type="number" step="any" required/></label>}
        <div className="row"><button disabled={busy}>{tr("호출")}</button>
        <button type="button" disabled={busy} onClick={()=>remove("removeService",{name:s.name},s.name)}>{tr("삭제")}</button></div>
        {result?.name===s.name && <p>{tr("결과 ")}{value(result.result)}{tr(" · 측정값 ")}{value(result.reading.value)} · {time(result.reading.timestamp)}</p>}
      </form>)}
    </article>
    <article><h2>{namespace(model).paths.get(asset)}{tr(" · 이벤트 구독")}</h2>
      <form onSubmit={submitValues(({name,filter})=>save("subscribe",{subscription:{name,asset,event,filter:filter||null}}))}>
        <label>{tr("구독 이름")}<input required name="name"/></label>
        <label>{tr("이벤트")}<select value={event} onChange={e=>choose(e.target.value)}>{Object.entries(events).map(([k,v])=><option key={k} value={k}>{tr(v)}</option>)}</select></label>
        <label>{tr("대상")}<select key={event} name="filter"><option value="">{tr("전체")}</option>{filters.map(f=><option key={f.name}>{f.name}</option>)}</select></label>
        <button disabled={busy||!asset}>{tr("구독 등록")}</button>
      </form>
      <small>{tr("데이터 이력에서 기록 종류를 구독 알림으로 선택해 확인하세요.")}</small>
      {model.catalog.subscriptions.filter(s=>s.asset===asset).map(s=><div className="line row" key={s.name}>{s.name} · {tr(events[s.event])} · {s.filter||tr("전체")}
        <button disabled={busy} onClick={()=>remove("unsubscribe",{name:s.name},s.name)}>{tr("구독 해제")}</button></div>)}
    </article>
  </div>;
}

function Versions({model,team,api,busy,save,ask,reset}){
  const [rows,set]=useState([]),[before,page]=useState(null),[error,fail]=useState("");
  useEffect(()=>{
    let live=true;
    api("industrial",{team,action:"versions",before}).then(list=>{if(live){set(list);fail("");}}).catch(e=>{if(live)fail(e.message);});
    return ()=>{live=false;};
  },[team,model.revision,before]);
  async function restore(version){
    try{
      const v=await api("industrial",{team,action:"version",version});
      if(await ask(tr("모델 v")+version+tr(" 복구"),tr("설비 ")+v.assets.length+tr("개, 템플릿 ")+v.templates.length+tr("개, 연결 ")+v.bindings.length+tr("개로 팀 설정 전체를 교체합니다. 측정 이력은 유지됩니다."),tr("복구"),true))
        save("restore",{version},()=>{reset();page(null);});
    }catch(e){fail(e.message);}
  }
  return <article><h2>{tr("팀 모델 버전 · v")}{model.revision}</h2>
    <p>{tr("복구하면 새 버전이 생성됩니다. 데이터 소스 설정이 다르거나 발생 중인 알람이 있으면 복구할 수 없습니다.")}</p>
    {error && <p role="alert">{tr(error)}</p>}
    {rows.map(v=><div key={v.revision} className="line row"><b>v{v.revision}</b>{time(v.created)} · {v.actor}
      {model.revision===v.revision?tr("현재 버전"):<button disabled={busy} onClick={()=>restore(v.revision)}>{tr("복구")}</button>}</div>)}
    {before && <button onClick={()=>page(null)}>{tr("최신 버전")}</button>}
    {rows.length===50 && <button onClick={()=>page(rows.at(-1).revision)}>{tr("이전 기록")}</button>}
  </article>;
}

function Discover({team,api,asset,source,save,busy}){
  const [matches,set]=useState(null),[prefix,change]=useState(""),[error,fail]=useState("");
  const [pending,wait]=useState(false);
  async function scan(){
    wait(true);fail("");set(null);
    try{set(await api("industrial",{team,action:"discover",asset,source,prefix}));}
    catch(e){fail(e.message);}
    finally{wait(false);}
  }
  return <details className="line">
    <summary>{tr("PLC 태그 자동 매핑")}</summary>
    <small>{tr("아래 데이터 소스에서 이름과 형식이 맞는 미연결 속성을 찾습니다. 정상 수신한 최근 태그만 표시합니다.")}</small>
    <label>{tr("태그 접두어")}<input value={prefix} disabled={pending} onChange={e=>{change(e.target.value);set(null);}}/></label>
    <button disabled={busy||pending} onClick={scan}>{tr("수신 태그 탐색")}</button>
    {error && <p role="alert">{tr(error)}</p>}
    {matches?.length===0 && <p>{tr("일치하는 태그가 없습니다.")}</p>}
    {!!matches?.length && <form onSubmit={e=>{
      e.preventDefault();
      const properties=new FormData(e.currentTarget).getAll("match");
      if(properties.length)save("autoBind",{asset,source,prefix,properties});
    }}>
      {matches.map(m=><label key={m.property}><input type="checkbox" name="match" defaultChecked value={m.property}/>
        {m.tag} → {m.property} · {m.type}</label>)}
      <button disabled={busy}>{tr("선택 연결")}</button>
    </form>}
  </details>;
}

function Remote({team,asset,assetPicker,api,model,ask,save,busy,remove}){
  const [rows,set]=useState([]),[error,fail]=useState("");
  const states={PENDING:"응답 대기",TIMEOUT:"기한 초과 · 실행 여부 미확인",SUCCEEDED:"성공",FAILED:"실패",UNAVAILABLE:"전송 불가"};
  useEffect(()=>{
    let live=true,timer;
    async function refresh(){
      try{
        const list=await api("industrial",{team,action:"calls"});
        if(live){set(list);fail("");}
      }catch(e){if(live)fail(e.message);}
      if(live)timer=setTimeout(refresh,2000);
    }
    refresh();
    return ()=>{live=false;clearTimeout(timer);};
  },[team,busy]);
  const services=model.catalog.services.filter(s=>s.asset===asset && s.operation==="REMOTE");
  return <div className="cols-i">
    <article><h2>{tr("Node-RED 원격 서비스")}</h2>{assetPicker}
      <small>{tr("장치의 Service In 노드에 같은 소스 UUID, 설비와 서비스 이름을 설정하세요.")}</small>
      <form onSubmit={submitValues(({name,source})=>save("service",{service:{asset,name:name.trim(),source,operation:"REMOTE"}}))}>
        <label>{tr("대상 소스")}<select name="source" required>{model.sources.filter(s=>s.enabled).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label>{tr("원격 서비스 이름")}<input required name="name"/></label>
        <button disabled={!asset||busy}>{tr("원격 서비스 등록")}</button>
      </form>
      {services.map(s=>{
        const target=model.sources.find(x=>x.id===s.source);
        return <form className="line" key={s.name} onSubmit={submitValues(async data=>{
          const argument=Number(data.argument);
          if(await ask(tr("원격 서비스 호출"),target.name+" · "+namespace(model).paths.get(asset)+" · "+s.name+"("+argument+tr(") 실행을 요청합니다."),tr("호출"),true))
            save("remote",{name:s.name,argument,requestId:crypto.randomUUID()});
        })}>
          <b>{target.name} · {s.name}</b>
          <label>{tr("숫자 인수")}<input name="argument" required type="number" step="any"/></label>
          <div className="row"><button disabled={busy||!target.enabled}>{tr("실행 요청")}</button>
          <button type="button" disabled={busy} onClick={()=>remove("removeService",{name:s.name},s.name)}>{tr("삭제")}</button></div>
        </form>;
      })}
    </article>
    <article><h2>{tr("팀 호출 이력")}</h2>
      <small>{tr("최근 50건 · 응답 기한 15초 · 기한 초과 시 장치 상태를 먼저 확인하세요.")}</small>
      {error && <p role="alert">{tr(error)}</p>}
      {rows.map(r=><div className="line" key={r.requestId}>
        <b>{namespace(model).paths.get(r.asset)||r.asset} · {r.service}({r.argument})</b>
        <p>{tr(states[r.status])}{tr(" · 결과 ")}{value(r.result)}</p>
        <small>{time(r.created)} · {r.actor} {r.finished && " · "+(r.finished-r.created)+" ms"}</small>
        <code>{r.requestId}</code>
      </div>)}
    </article>
  </div>;
}

function AccessLog({api,team}){
  const [list,show]=useState([]),[error,fail]=useState(""),[refresh,reload]=useState(0);
  useEffect(()=>{
    let live=true;
    api("industrial",{team,action:"accessLog"}).then(rows=>{if(live){show(rows);fail("");}})
      .catch(e=>{if(live)fail(e.message);});
    return ()=>{live=false;};
  },[api,team,refresh]);
  return <article><div className="row"><h2>{tr("산업 데이터 접근 감사")}</h2>
    <button onClick={()=>reload(n=>n+1)}>{tr("기록 갱신")}</button></div>
    <small>{tr("최근 100건 · 외부 키 요청과 관리자 변경 요청의 권한 판정입니다. 실행 결과는 호출 이력에서 확인하세요.")}</small>
    {error && <p role="alert">{tr(error)}</p>}
    <div className="scroll-i"><table><thead><tr>{["시각","사용자 또는 키 ID","작업","설비","대상","권한"].map(h=><th key={h}>{tr(h)}</th>)}</tr></thead>
    <tbody>{list.map(r=><tr key={r.id}><td>{time(r.time)}</td><td>{r.actor}</td><td>{r.action}</td>
      <td>{r.asset}</td><td>{r.target}</td><td className={r.allowed?"good-i":"warn-i"}>{r.allowed?tr("허용"):tr("거부")}</td></tr>)}</tbody></table></div>
  </article>;
}

function AssetBatch({revision,save,busy,selectAsset}){
  const [batchText,setText]=useState("");
  const [preview,setPreview]=useState(null);
  const valid=preview && preview.revision===revision;
  const count=batchText.split(/\r?\n/).filter(line=>line.trim()).length;
  return <section className="batch-i">
    <h2>{tr("설비 일괄 등록")}</h2>
    <p>{tr("표의 제목 행을 빼고 설비 이름, 템플릿, 상위 설비(선택) 순서로 붙여넣으세요. 탭이나 쉼표로 구분합니다.")}</p>
    <textarea aria-label={tr("설비 일괄 입력")} rows={5} disabled={busy} value={batchText}
      placeholder={tr("펌프-01,펌프형,라인-A\n라인-A,생산라인")}
      onChange={e=>{setText(e.target.value);setPreview(null);}}/>
    <div className="row">
      <button disabled={busy||!count||count>500||batchText.length>210000}
        onClick={()=>save("previewAssets",{batchText},result=>setPreview({...result,revision}))}>{tr("등록 미리보기")}</button>
      <small>{count}{tr(" / 500행")}</small>
    </div>
    {batchText.length>210000 && <p role="alert">{tr("21만 자 이하로 나누어 입력하세요.")}</p>}
    {preview && !valid && <p>{tr("모델이 변경되었습니다. 다시 미리보기 하세요.")}</p>}
    {valid && (preview.errors.length ?
      <div role="alert" className="batch-list-i warn-i">{preview.errors.map((e,i)=><p key={i}>{e}</p>)}</div> :
      <>
        <div className="batch-list-i">{preview.rows.map(r=><div className="line" key={r.name}>
          <b>{r.parent && r.parent+" › "}{r.name}</b> · {r.template}{tr(" · 속성 ")}{r.fields}{tr("개")}</div>)}</div>
        <button className="primary-i" disabled={busy} onClick={()=>save("importAssets",{batchText},()=>{
          setPreview(null);setText("");selectAsset(preview.rows[0].name);
        })}>{tr("설비 ")}{preview.rows.length}{tr("개 등록")}</button>
      </>)}
  </section>;
}

const checkMessages={
  MQTT_OFFLINE:"엔진의 MQTT 연결을 확인하세요.", STORAGE_BLOCKED:"디스크 용량과 쓰기 권한을 확인하세요.",
  WRITE_FAILED:"이력 저장 실패 · DB 연결을 확인하세요.", QUEUE_FULL:"수신 대기열이 가득 찼습니다.",
  BACKLOG:"디스크에 저장 대기 중인 배치가 있습니다.", ACK_PENDING:"저장 확인을 기다리는 전송이 있습니다.",
  NO_ASSETS:"팀에 설비를 등록하세요.", NO_BINDINGS:"수집 태그와 설비 속성을 연결하세요."
};
function CollectionCheck({team,api,revision,paths}){
  const [report,setReport]=useState(null);
  const [running,setRunning]=useState(false);
  const [error,setError]=useState("");
  async function check(){
    setRunning(true);setError("");setReport(null);
    try{setReport(await api("industrial",{team,action:"collectionCheck"}));}
    catch(e){setError(e.message);}
    finally{setRunning(false);}
  }
  function download(){
    const link=document.createElement("a");
    link.href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:"application/json"}));
    link.download="collection-"+report.checkedAt+".json";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),10000);
  }
  return <article>
    <div className="row"><h2>{tr("수집 점검 · ")}{team}</h2>
      <button className="primary-i" disabled={running} onClick={check}>{running?tr("점검 중…"):tr("수집 상태 점검")}</button>
    </div>
    <small>{tr("현재 팀의 속성 품질과 전체 엔진의 연결·저장 상태를 검사합니다. 장치 및 PLC의 동작은 별도로 확인하세요.")}</small>
    {error && <p role="alert">{tr(error)}</p>}
    {report && <div aria-live="polite">
      <p>{tr("점검 시각 ")}{time(report.checkedAt)}{tr(" · 모델 v")}{report.revision}{tr(" · 설비 ")}{report.assets}{tr("대")}</p>
      {revision!==report.revision && <p className="warn-i">{tr("모델이 변경되었습니다. 다시 점검하세요.")}</p>}
      {[...report.blockers,...report.warnings].map(k=><p className="warn-i" key={k}>{tr(checkMessages[k]||k)}</p>)}
      <div className="row"><b>{tr("정상 속성 ")}{report.good} / {report.total}</b>
        {Object.entries(report.counts).filter(([k])=>k!=="GOOD").map(([k,n])=><span key={k} className="warn-i">{tr(states[k])||k} {n}</span>)}
        <button onClick={download}>{tr("점검 결과 저장")}</button>
      </div>
      {report.total-report.good>report.issues.length && <p>{tr("상세 목록과 파일에는 처음 500건만 표시합니다.")}</p>}
      <div className="batch-list-i">{report.issues.map(i=><div className="line" key={JSON.stringify([i.asset,i.property])}>
        <b>{paths.get(i.asset)||i.asset} › {i.property}</b> · {tr(states[i.state])||i.state}
        {i.source && <small> {i.source} / {i.tag}</small>} <small>{time(i.timestamp)}</small>
      </div>)}</div>
    </div>}
  </article>;
}

const pathStates={UNKNOWN:"관측 없음",PENDING:"반영 대기",NEWER:"더 최신 값 존재",MATCH:"일치",
  CONFLICT:"불일치",NOT_FOUND:"이력 미확인",ERROR:"조회 오류"};
function PathCheck({team,sources,api}){
  const [id,choose]=useState(sources[0]?.id||"");
  const [r,set]=useState(null);
  const [busy,lock]=useState(false);
  const [error,fail]=useState("");
  async function run(){
    lock(true);fail("");set(null);
    try{set(await api("industrial",{team,action:"pathCheck",source:id}));}
    catch(e){fail(e.message);}
    finally{lock(false);}
  }
  return <article>
    <h2>{tr("데이터 전달 경로")}</h2>
    <div className="row">
      <label>{tr("진단 수집원")}<select value={id} disabled={busy} onChange={e=>{choose(e.target.value);set(null);fail("");}}>
        {sources.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
      </select></label>
      <button disabled={busy||!id} onClick={run}>{busy?tr("대조 중…"):tr("전달 경로 진단")}</button>
    </div>
    <small>{id?tr("최근 수신 배치의 첫 태그를 대조합니다. 시험 데이터나 제어 명령은 보내지 않습니다."):tr("먼저 데이터 소스를 등록하세요.")}</small>
    {error && <p role="alert">{tr(error)}</p>}
    {r && <section aria-live="polite">
      <p>{time(r.checkedAt)} · {r.enabled?tr("수집 활성"):tr("수집 중지")} · MQTT {r.mqtt==="online"?tr("연결됨"):tr("연결 안 됨")}</p>
      {!r.devices.length && <p>{tr("배포본에서 연결 장치를 찾지 못했습니다. 외부 Node-RED 또는 수집원 설정을 확인하세요.")}</p>}
      {r.devices.length>0 && <small>{tr("배포본 기준 후보 ")}{r.devices.length}{tr("대 · 실제 발신 장치는 확정할 수 없습니다.")}</small>}
      {r.devices.map((d,i)=><div className="line" key={i}><b>{d.name}</b> · Agent {d.online?tr("연결됨"):tr("응답 미확인")} ·
        Node-RED {d.running?tr("실행 중"):d.online&&!d.applied?tr("배포 버전 확인 필요"):tr("실행 미확인")}
        {d.editorChanged && tr(" · 편집기 변경 확인 필요")}<small>{tr(" 마지막 보고 ")}{time(d.seen)}</small></div>)}
      {r.received ? <>
        <p>{tr("대표 태그 ")}{r.tag}{tr(" · 품질 ")}{r.quality} · {r.stale?tr("갱신 지연"):tr("진단 시점에 유효")}</p>
        <small>{tr("측정 ")}{time(r.timestamp)}{tr(" · MQTT 수신 ")}{time(r.received)}</small>
        <div className="health-grid">{[["Java 최신값",r.engine],["PostgreSQL 이력",r.database]].map(([k,v])=>
          <div key={k} className="strip-i"><small>{tr(k)}</small><p className={v==="MATCH"?"good-i":"warn-i"}>{tr(pathStates[v])}</p></div>)}</div>
        {r.database!=="MATCH" && <small>{tr("저장 지연이나 보존 기간을 확인하고 다시 진단하세요.")}</small>}
      </> : <p>{tr("현재 엔진에 수신 기록이 없습니다. 수집원 UUID와 발행 주기를 확인하세요.")}</p>}
    </section>}
  </article>;
}

function Assigned({assets,paths,visit}){
  const [query,search]=useState("");
  const matches=assets.filter(a=>paths.get(a.name).toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <div className="row assigned-head"><h3>{tr("적용 설비")}</h3><small>{matches.length}{tr("대")}</small>
      <input type="search" aria-label={tr("적용 설비 검색")} placeholder={tr("설비명 또는 경로 검색")} value={query} onChange={e=>search(e.target.value)}/>
    </div>
    <div className="record-list assigned-list">{matches.map(a=>{
      const names=paths.get(a.name).split("/");
      const title=names.pop();
      return <button key={a.name} onClick={()=>visit(a.name)}><span>{title}<small>{names.join(" / ")||tr("최상위")}</small></span><ChevronRight size={15}/></button>;
    })}</div>
    {!matches.length&&<p>{query?tr("일치하는 설비가 없습니다."):tr("적용된 설비가 없습니다.")}</p>}
  </>;
}
