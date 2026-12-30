import fs from "node:fs";
import {createHash} from "node:crypto";
const dir=process.argv[2];
const results=["locks","java"].flatMap(name=>JSON.parse(fs.readFileSync(dir+"/"+name+".json")).Results||[]);
const groups=["agent/Cargo.lock","package-lock.json","runtime/package-lock.json","Java"];
const counts=[];
for(const [index,target] of groups.entries()){
  const result=results.find(r=>r.Target===target && r.Type===["cargo","npm","npm","jar"][index]);
  if(!result) throw Error("Missing scan target "+target);
  const findings=result.Vulnerabilities||[];
  counts.push({target,total:findings.length,blocking:findings.filter(v=>!["LOW","MEDIUM"].includes(v.Severity)).length});
}
const inputs=["agent/Cargo.lock","package-lock.json","agent/runtime/package-lock.json","data-platform/build/libs/flow-data-platform.jar"];
const staged=["locks/agent/Cargo.lock","locks/package-lock.json","locks/runtime/package-lock.json","java/flow-data-platform.jar"];
const digests=Object.fromEntries(inputs.map((name,i)=>[name,createHash("sha256").update(fs.readFileSync(dir+"/"+staged[i])).digest("hex")]));
const report={at:new Date(),digests,counts,results};
fs.writeFileSync(".release-check/trivy.json",JSON.stringify(report,null,2));
const lines=["# 출시 전 검토가 필요한 의존성", "",
  report.at.toISOString()+" Trivy 검사 결과에서 HIGH, CRITICAL 및 미분류 항목을 추렸다.",
  "탐지 건수는 패키지 설치 위치별로 집계한다. 실제 영향과 조치 여부는 별도 검토가 필요하다.","",
  "| 검사 대상 | 모듈 | 버전 | 심각도 | 식별자 |",
  "| --- | --- | --- | --- | --- |"];
const clean=x=>String(x??"UNKNOWN").replace(/[^A-Za-z0-9@_./:+-]/g,"_");
for(const r of results)for(const v of r.Vulnerabilities||[]){
  if(["LOW","MEDIUM"].includes(v.Severity))continue;
  lines.push("| "+[r.Target,v.PkgName,v.InstalledVersion,v.Severity,v.VulnerabilityID].map(clean).join(" | ")+" |");
}
fs.writeFileSync(".release-check/findings.md",lines.join("\n")+"\n");
console.table(counts);
if(counts.some(r=>r.blocking)) process.exitCode=1;
