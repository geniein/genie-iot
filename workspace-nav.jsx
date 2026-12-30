import { tr } from "./i18n.mjs";
import React,{useState,useEffect} from "react";
import {ChevronDown, Network, Cable, Boxes, BellRing, History, Workflow, Activity, ShieldCheck, ChartNoAxesCombined, PanelsTopLeft, Layers3} from "lucide-react";
import {icons} from "./dashboard";

export const views=["소스와 태그","설비 템플릿","설비 등록","속성 연결","계산 속성","알람 규칙","데이터 이력","엔진 관제","설비 구조","서비스·구독","모델 버전","원격 호출","접근 감사","UNS 탐색기"];
export const modeling=[1,2,3,4,8,10];
export const parentView=i=>modeling.includes(i)?1:i===11?9:i;
export const titleFor=i=>modeling.includes(i)?"설비 모델링":views[parentView(i)];
const groups=[
  ["Edge 관리",["애플리케이션","인스턴스","플로우","라이브러리","파이프라인","배포 예약","배포 결과","소프트웨어"]],
  ["산업 데이터",[13,0,1,5,6,9,"설비 대시보드"]],
  ["운영 관리",["모니터링","운영 로그",7,12,"감사 기록","인프라 운영"]],
  ["시스템",["설정","팀 관리","플랫폼 관리","업데이트 센터","사용량 및 비용"]]
];
const symbols={13:Network,0:Cable,1:Boxes,5:BellRing,6:History,9:Workflow,7:Activity,12:ShieldCheck,"사용량 및 비용":ChartNoAxesCombined,"설비 대시보드":PanelsTopLeft};
export function WorkspaceNav({tabs,page,go,tab,changeTab}){
  const [fold,set]=useState({});
  const [compact,resize]=useState(()=>window.innerWidth<=900);
  useEffect(()=>{
    const media=window.matchMedia("(max-width:900px)");
    const update=()=>resize(media.matches);
    media.addEventListener("change",update);
    return ()=>media.removeEventListener("change",update);
  },[]);
  const industry=tabs.includes("산업 데이터");
  const active=page==="산업 데이터"?parentView(tab):page==="장치 상세"?"인스턴스":page;
  function navigate(id){
    const sub=typeof id==="number";
    if(sub)changeTab(id);
    go(sub?"산업 데이터":id);
  }
  const available=groups.map(([label,list])=>[label,list.filter(id=>typeof id==="number"?industry:tabs.includes(id))]);
  useEffect(()=>{
    if(compact)return;
    const group=available.find(([,ids])=>ids.includes(active))?.[0];
    if(group)set(old=>old[group]?{...old,[group]:false}:old);
  },[active,compact]);
  if(compact)return <nav aria-label={tr("주 메뉴")} className="compact-nav">
    <select value={active} aria-label={tr("화면 이동")} onChange={e=>navigate(/^\d+$/.test(e.target.value)?Number(e.target.value):e.target.value)}>
      <option value="개요">{tr("개요")}</option>
      {available.map(([label,ids])=>ids.length>0&&<optgroup key={label} label={tr(label)}>
        {ids.map(id=><option key={id} value={id}>{typeof id==="number"?tr(titleFor(id)):tr(id)}</option>)}
      </optgroup>)}
    </select>
  </nav>;
  function item(id){
    const sub=typeof id==="number";
    const Icon=symbols[id]||icons[tabs.indexOf(id)]||Layers3;
    return <button key={id} className={id===active?"active":""} aria-current={id===active?"page":undefined}
      onClick={()=>navigate(id)}>
      <Icon size={17}/>{sub?tr(titleFor(id)):tr(id)}</button>;
  }
  return <nav className="workspace-nav" aria-label={tr("주 메뉴")}>
    {item("개요")}
    {available.map(([label,allowed])=>{
      if(!allowed.length)return null;
      return <details key={label} open={!fold[label]} className="rail-group">
        <summary className="rail-title" onClick={e=>{e.preventDefault();set({...fold,[label]:!fold[label]});}}>{tr(label)}<ChevronDown size={14}/></summary>
        {allowed.map(item)}
      </details>;
    })}
  </nav>;
}
