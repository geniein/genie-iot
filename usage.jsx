import { tr, locale } from "./i18n.mjs";
import React,{useEffect,useState,useRef} from "react";
import {useAsk} from "./dialogs";
import {Download,RefreshCw} from "lucide-react";
import "./usage.css";

const num=n=>n.toLocaleString(locale());
const won=n=>locale()==="ko-KR"?num(n)+"원":new Intl.NumberFormat(locale(),{style:"currency",currency:"KRW",currencyDisplay:"code"}).format(n);
const current=()=>new Date(Date.now()+32400000).toISOString().slice(0,7);

function statement(team,d){
  const rows=[
    [tr("팀"),team,tr("사용 월"),d.month,tr("한국시간"),tr("부가세 제외")],
    [tr("항목"),tr("사용량"),tr("단위"),tr("단가(원)"),tr("금액(원)")],
    ["Agent",d.days,tr("대·일"),d.rates.agent+tr(" / 대·월"),d.agentCost],
    [tr("수집"),d.points,tr("포인트"),d.rates.points+tr(" / 100만"),d.pointCost],
    [tr("합계"),"","","",d.total],[],
    [tr("일자"),tr("활성 Agent"),tr("수집 포인트")],
    ...d.daily.map((v,i)=>[d.month+"-"+String(i+1).padStart(2,"0"),d.activeDaily[i],v]),
    [],[tr("장치"),"ID",tr("활성 일수")],...d.devices.map(x=>[x.name,x.id,x.days]),
    [],[tr("수집원"),"ID",tr("포인트")],...d.sources.map(x=>[x.name,x.id,x.points])
  ];
  const cell=v=>'"'+String(v).replace(/^(?=\s*[=+@-])/,"'").replaceAll('"','""')+'"';
  const url=URL.createObjectURL(new Blob(["\uFEFF"+rows.map(r=>r.map(cell).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"}));
  const a=document.createElement("a");a.href=url;a.download="usage-"+d.month+".csv";a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export default function Usage({api,team}){
  const [month,pick]=useState(current),[d,set]=useState(null),[error,warn]=useState(""),[saving,lock]=useState(false);
  const [day,select]=useState(0),[updated,stamp]=useState("");
  const ask=useAsk(),seq=useRef(0),writing=useRef(false);
  async function load(params={}){
    if(!month)return;
    const n=++seq.current;
    try{
      const r=await api("usage",{team,month,action:"view",...params});
      if(n!==seq.current)return;
      set(r);warn("");stamp(new Date().toLocaleTimeString(locale()));
    }catch(e){if(n===seq.current)warn(e.message);}
  }
  useEffect(()=>{
    set(null);warn("");select(month===current()?Number(new Date(Date.now()+32400000).toISOString().slice(8,10))-1:0);
    load();
    const timer=setInterval(()=>{if(!writing.current&&!document.hidden&&month===current())load();},30000);
    return ()=>{clearInterval(timer);seq.current++;};
  },[month]);
  async function save(e){
    e.preventDefault();
    const form=new FormData(e.currentTarget);
    const agentRate=Number(form.get("agent")),pointRate=Number(form.get("points"));
    if(!await ask(tr("팀 단가 변경"),team+" · "+month+tr(" 전체와 이후에 월 ")+won(agentRate)+tr("/대, 100만 포인트당 ")+won(pointRate)+tr("을 적용합니다."),tr("변경")))return;
    writing.current=true;lock(true);
    try{await load({action:"rates",agentRate,pointRate,version:d.rates.version});}
    finally{writing.current=false;lock(false);}
  }
  const max=Math.max(1,...(d?.daily||[]));
  return <div className="industrial usage">
    <div className="row">
      <input type="month" aria-label={tr("사용 월")} value={month} min="2000-01" max={current()} disabled={saving} onChange={e=>pick(e.target.value)}/>
      <button onClick={()=>load()} disabled={!month||saving}><RefreshCw size={15}/>{tr(" 새로고침")}</button>
      <small style={{marginRight:"auto"}}>{d&&updated+tr(" 기준 · ")}{tr("한국시간 · 부가세 제외")}</small>
      <button className="primary-i" disabled={!d||saving||!!error} onClick={()=>statement(team,d)}><Download size={15}/>{tr(" 명세서 CSV")}</button>
    </div>
    {error&&<article role="alert">{tr(error)}</article>}
    {!month?<p>{tr("조회 월을 선택하세요.")}</p>:!d&&!error?<p>{tr("사용량 조회 중…")}</p>:null}
    {d&&<>
      <div className="u-cards">
        <article><small>{d.current?tr("이번 달 누적 비용"):tr("월 이용료")}</small><strong>{won(d.total)}</strong>
          <span>{d.current?tr("월말 예상 ")+won(d.forecast):d.month+tr(" 명세")}</span></article>
        <article><small>Device Agent</small><strong>{won(d.agentCost)}</strong>
          <span>{d.current?tr("현재 ")+d.devices.filter(x=>x.active).length+tr("대"):tr("이용 ")+d.devices.length+tr("대")}{tr(" · 누적 ")}{num(d.days)}{tr("대·일")}</span></article>
        <article><small>{tr("데이터 수집")}</small><strong>{won(d.pointCost)}</strong>
          <span>{tr("저장된 원시 데이터 ")}{num(d.points)}{tr("포인트")}</span></article>
      </div>
      <article>
        <div className="row"><h2>{tr("일별 수집량")}</h2>
          <small>{d.current&&tr("직전 1분 평균 ")+num(d.lastMinute/60)+" p/s · "}{tr("최대 1분 평균 ")}{num(d.peakMinute/60)} p/s</small>
        </div>
        <p>{day+1}{tr("일　")}{num(d.daily[day]??0)}{tr("포인트 · 활성 Agent ")}{d.activeDaily[day]}{tr("대")}</p>
        <div className="u-bars">{d.daily.map((v,i)=><button key={i} onFocus={()=>select(i)} onClick={()=>select(i)}
          aria-pressed={day===i} aria-label={i+1+tr("일 ")+num(v)+tr("포인트")}><i style={{height:v?Math.max(4,v/max*100)+"%":"2px"}}/><small>{i+1}</small></button>)}</div>
        {!d.points&&<p>{tr("이 달에 저장된 원시 데이터가 없습니다.")}</p>}
      </article>
      <div className="u-tables">{[["장치별 활성 일수",d.devices,"활성 일수"],["수집원별 데이터",d.sources,"포인트"]].map(([title,rows,unit])=>
        <article key={title}><h2>{tr(title)}</h2><div className="scroll-i"><table><thead><tr><th>{tr("이름")}</th><th>{tr(unit)}</th></tr></thead>
        <tbody>{rows.map(x=><tr key={x.id}><td title={x.id}>{x.name}</td><td>{num(x.days??x.points)}</td></tr>)}</tbody></table>
        {!rows.length&&<p>{tr("이용 내역이 없습니다.")}</p>}</div></article>)}</div>
      <article><h2>{tr("팀 요금 단가")}</h2>
        <form className="row" key={d.rates.version} onSubmit={save}>
          <label>{tr("Agent 1대당 월 단가 (원)")}<input name="agent" type="number" min="0" max="1000000000" defaultValue={d.rates.agent} required disabled={!d.current||saving}/></label>
          <label>{tr("100만 포인트당 단가 (원)")}<input name="points" type="number" min="0" max="1000000000" defaultValue={d.rates.points} required disabled={!d.current||saving}/></label>
          {d.current&&<button type="submit" disabled={saving}>{tr("단가 저장")}</button>}
        </form>
        <p>{tr("승인된 장치는 오프라인이어도 활성일로 계산합니다. 월 단가를 해당 월의 일수로 나눠 적용합니다.")}</p>
        <small>{tr("원시 태그는 저장 시점에 한 번 계산합니다. 월말 예상액은 현재 활성 대수와 월초부터의 평균 수집 속도를 기준으로 합니다.")}</small>
      </article>
    </>}
  </div>;
}
