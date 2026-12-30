import test from "node:test";
import assert from "node:assert/strict";
import {compareField,validatePerformance} from "./evidence.mjs";
test("multiple sources, reordered storage, missing, duplicate and changed samples",()=>{
  const sources=["A","B"];
  const batches=sources.flatMap((source,i)=>[1,2].map(timestamp=>({source,timestamp,
    points:[{tag:"D100",value:i+timestamp,quality:"GOOD"}]})));
  const rows=batches.map(({source,timestamp,points:[{tag,value,quality}]})=>({source,tag,sample:{timestamp,value,quality}})).reverse();
  const fixture={sources,batches,rows};
  assert.equal(compareField(fixture).samples,4);
  assert.throws(()=>compareField({...fixture,rows:rows.slice(1)}));
  assert.throws(()=>compareField({...fixture,rows:rows.concat(rows[0])}));
  assert.throws(()=>compareField({...fixture,sources:["A"]}));
  rows[0].sample.value=0;
  assert.throws(()=>compareField(fixture));
});
test("incomplete soak, smoke-only or losses cannot qualify",()=>{
  const report={plan:{points:50,seconds:20,p95ms:200},accepted:1000,persisted:1000,p95:100,pass:true,errors:0,metrics:{history:{backlog:0,retries:0}}};
  const soak={phase:"passed",completed:[2,8,24,72]};
  validatePerformance(report,soak);
  for(const patch of [{persisted:999},{p95:null},{p95:201},{plan:{points:1000,seconds:1,p95ms:200}}])
    assert.throws(()=>validatePerformance({...report,...patch},soak));
  assert.throws(()=>validatePerformance(report,{...soak,completed:[2]}));
});
