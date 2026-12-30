import {test} from "node:test";
import assert from "node:assert/strict";
import {impact,coverage} from "./impact.mjs";

const runtime="agent/runtime/node_modules/ws";
const packages={[runtime]:["ws","1"],"node_modules/ws":["ws","2"]};
const inventory={java:["BOOT-INF/lib/lib.jar"],rust:[{name:"rs",version:"1"}]};
const scan={results:[
  {Type:"cargo",Target:"agent/Cargo.lock",Packages:[{Name:"rs",Version:"1"}]},
  {Type:"npm",Target:"package-lock.json",Packages:[{Name:"ws",Version:"2"}]},
  {Type:"npm",Target:"runtime/package-lock.json",Packages:[{Name:"ws",Version:"1"}]},
  {Type:"jar",Target:"Java",Packages:[{FilePath:"boot.jar/BOOT-INF/lib/lib.jar"}]}
]};
test("coverage checks versions independently in platform and runtime",()=>{
  assert.equal(coverage(scan,inventory,packages).length,4);
  assert.throws(()=>coverage(scan,inventory,{...packages,[runtime]:["ws","2"]}));
  assert.throws(()=>coverage(scan,{...inventory,java:["missing.jar"]},packages));
});
test("runtime findings cannot match a platform-only version; missing locations remain blocking",()=>{
  const copy=structuredClone(scan);
  copy.results[2].Vulnerabilities=["1","2"].map(InstalledVersion=>({PkgName:"ws",InstalledVersion,Severity:"HIGH"}));
  const result=impact(copy,inventory,packages);
  assert.deepEqual(result.map(v=>v.locations),[[runtime],[]]);
});
