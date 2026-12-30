import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {execFileSync,spawnSync} from "node:child_process";
test("synthetic signed QA evidence is tied to exact archive and scan; blocking findings override review",t=>{
  const d=fs.mkdtempSync(path.join(os.tmpdir(),"flow-gate-"));
  t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
  function keys(name){
    const {privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:3072});
    fs.writeFileSync(d+"/"+name,publicKey.export({format:"pem",type:"spki"}));
    return file=>fs.writeFileSync(file+".sig",sign("sha256",fs.readFileSync(file),privateKey));
  }
  const pack=keys("pack"),review=keys("review");
  const hash=f=>createHash("sha256").update(fs.readFileSync(f)).digest("hex");
  const archive=d+"/test.tgz",report=d+"/trivy.json";
  const digests=Object.fromEntries(["agent/Cargo.lock","package-lock.json","agent/runtime/package-lock.json",
    "data-platform/build/libs/flow-data-platform.jar","agent/target/release/flow-agent"].map(n=>[n,"1".repeat(64)]));
  fs.mkdirSync(d+"/kit");
  for(const key of Object.keys(digests)){
    const file=d+"/kit/"+key;
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,"fixture");
    digests[key]=hash(file);
  }
  fs.writeFileSync(d+"/kit/release-inventory.json",JSON.stringify({artifacts:digests,npm:[],java:[],rust:[]}));
  execFileSync("tar",["-czf",archive,"-C",d,"kit"],{env:{...process.env,COPYFILE_DISABLE:"1"}});
  pack(archive);
  const results=["agent/Cargo.lock","package-lock.json","runtime/package-lock.json","Java"]
    .map((Target,i)=>({Target,Packages:[{Name:"fixture",Version:"1"}],Type:["cargo","npm","npm","jar"][i]}));
  const sources=["A","B"];
  const batches=sources.flatMap(source=>[1,2].map(timestamp=>({source,timestamp,points:[{tag:"X",quality:"GOOD",value:1}]})));
  const rows=batches.map(({source,timestamp})=>({source,tag:"X",sample:{timestamp,quality:"GOOD",value:1}}));
  const services=Object.fromEntries(["win32","linux","darwin"].map(s=>[s,{boot:"a",afterBoot:"b",binarySha256:"1".repeat(64),active:true,autostart:true,installerVerified:true}]));
  function submit(){
    fs.writeFileSync(report,JSON.stringify({at:new Date(),digests,results}));
    fs.writeFileSync(d+"/review.json",JSON.stringify({archiveSha256:hash(archive),scanSha256:hash(report),
      field:{sources,batches,rows,physical:true},services,licensesApproved:true,regressionPassed:true,
      benchmark:{plan:{points:10,seconds:20,p95ms:100},p95:10,errors:0,pass:true,accepted:200,persisted:200,metrics:{history:{retries:0,backlog:0}}},
      soak:{phase:"passed",completed:[2,8,24,72]}}));
    review(d+"/review.json");
  }
  function run(){
    const r=spawnSync(process.execPath,["delivery/gate.mjs",archive,d],{env:{...process.env,FLOW_SIGN_PUBLIC:d+"/pack",FLOW_REVIEW_PUBLIC:d+"/review"}});
    if(process.env.FLOW_GATE_DEBUG)console.log(r.stderr.toString().slice(0,550));
    return JSON.parse(r.stdout).status;
  }
  submit();
  assert.equal(run(),"RC");
  const savedPackages=results[0].Packages;
  results[0].Packages=[];
  submit();
  assert.equal(run(),"HOLD");
  results[0].Packages=savedPackages;
  submit();
  fs.appendFileSync(report," ");
  assert.equal(run(),"HOLD");
  results[1].Vulnerabilities=[{Severity:"HIGH"}];
  submit();
  assert.equal(run(),"HOLD");
  delete results[1].Vulnerabilities;
  submit();
  fs.writeFileSync(d+"/kit/agent/Cargo.lock","unscanned");
  execFileSync("tar",["-czf",archive,"-C",d,"kit"],{env:{...process.env,COPYFILE_DISABLE:"1"}});
  pack(archive);
  submit();
  assert.equal(run(),"HOLD");
  fs.appendFileSync(archive,"tamper");
  assert.equal(run(),"HOLD");
});
