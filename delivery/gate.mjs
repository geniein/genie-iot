import {verifyContents,impact,coverage} from "./impact.mjs";
import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {createHash,createPublicKey} from "node:crypto";
import assert from "node:assert/strict";
import {compareField,validatePerformance} from "./evidence.mjs";

const [archive,dir=".release-check"]=process.argv.slice(2);
const read=name=>JSON.parse(fs.readFileSync(path.join(dir,name),"utf8"));
const checks=[];
function check(name,fn,accept=()=>true){
  try{const info=fn();checks.push({name,pass:accept(info),info});}
  catch(error){if(process.env.FLOW_GATE_DEBUG) console.error(name,error.message.slice(0,400));checks.push({name,pass:false});}
}
function verified(file,key){
  assert.ok(file&&key);
  execFileSync(process.execPath,["delivery/signature.mjs","verify",file,key],{stdio:"pipe"});
}
let inventory,digest,qa,packages,scan,scanHash;
check("archive",()=>{
  verified(archive,process.env.FLOW_SIGN_PUBLIC);
  inventory=JSON.parse(execFileSync("tar",["-xOzf",path.resolve(archive),"kit/release-inventory.json"],{maxBuffer:8000000}));
  const hash=createHash("sha256");
  const fd=fs.openSync(archive,"r"),buffer=Buffer.alloc(1024*1024);
  try { for(let n;(n=fs.readSync(fd,buffer))>0;) hash.update(buffer.subarray(0,n)); } finally { fs.closeSync(fd); }
  digest=hash.digest("hex");
  return digest;
});
check("contents",()=>{
  assert.ok(digest);
  packages=verifyContents(archive,inventory);
  return {packages:Object.keys(packages).length};
});
check("scan",()=>{
  const raw=fs.readFileSync(path.join(dir,"trivy.json"));
  scanHash=createHash("sha256").update(raw).digest("hex");
  scan=JSON.parse(raw);
  const age=Date.now()-Date.parse(scan.at);
  assert.ok(age>=0 && age<=86400000);
  const inputs=["agent/Cargo.lock","package-lock.json","agent/runtime/package-lock.json","data-platform/build/libs/flow-data-platform.jar"];
  for(const [i,target] of ["agent/Cargo.lock","package-lock.json","runtime/package-lock.json","Java"].entries()){
    const result=scan.results.find(r=>r.Target===target && r.Type===["cargo","npm","npm","jar"][i]);
    assert.ok(result && Array.isArray(result.Vulnerabilities??[]));
    const hash=scan.digests[inputs[i]];
    assert.match(hash,/^[0-9a-f]{64}$/);
    assert.equal(hash,inventory.artifacts[inputs[i]]);
  }
  assert.ok(packages);
  return coverage(scan,inventory,packages);
});
check("dependencies",()=>{
  assert.ok(packages);
  const findings=impact(scan,inventory,packages);
  return {blocking:findings.length,unmatched:findings.filter(f=>!f.locations.length).length,findings};
},info=>info.blocking===0);
check("review",()=>{
  verified(path.join(dir,"review.json"),process.env.FLOW_REVIEW_PUBLIC);
  assert.ok(!createPublicKey(fs.readFileSync(process.env.FLOW_SIGN_PUBLIC)).equals(createPublicKey(fs.readFileSync(process.env.FLOW_REVIEW_PUBLIC))));
  const review=read("review.json");
  assert.ok(digest && review.archiveSha256===digest);
  assert.equal(review.scanSha256,scanHash);
  qa=review;
});
check("licensing",()=>assert.equal(qa.licensesApproved,true));
check("regression",()=>assert.equal(qa.regressionPassed,true));
for(const os of ["darwin","linux","win32"])check(os,()=>{
  const r=qa.services[os];
  assert.ok(typeof r.boot==="string"&&r.boot&&typeof r.afterBoot==="string"&&r.afterBoot&&r.boot!==r.afterBoot);
  assert.match(r.binarySha256,/^[a-f0-9]{64}$/i);
  assert.ok(r.active===true && r.autostart===true && r.installerVerified===true);
});
check("field",()=>{assert.equal(qa.field.physical,true);return compareField(qa.field);});
check("performance",()=>validatePerformance(qa.benchmark,qa.soak));
const status=checks.every(c=>c.pass)?"RC":"HOLD";
console.log(JSON.stringify({status,checks},null,2));
if(status==="HOLD")process.exitCode=1;
