import assert from "node:assert/strict";

// Node-RED publishes source-tagged batches. Compare them with platform samples
// from the same observation window, independent of arrival order.
export function compareField({sources, batches, rows}) {
  assert.ok(Array.isArray(sources) && sources.length>=2 && new Set(sources).size===sources.length);
  for(const s of sources) assert.ok(typeof s==="string" && s.trim());
  const expected=new Map(), counts=new Map();
  const key=(s,t,ts)=>JSON.stringify([s,t,ts]);
  for(const {source,timestamp,points} of batches){
    assert.ok(sources.includes(source) && Number.isSafeInteger(timestamp) && timestamp>0);
    assert.ok(Array.isArray(points)&&points.length>0);
    for(const {tag,value,quality} of points){
      assert.ok(typeof tag==="string"&&tag.trim()&&quality==="GOOD");
      assert.ok(typeof value==="string"||typeof value==="boolean"||Number.isFinite(value));
      const id=key(source,tag,timestamp);
      assert.ok(!expected.has(id),"duplicate source sample");
      expected.set(id,{value,quality});
    }
    if(!counts.has(source)) counts.set(source,new Set());
    counts.get(source).add(timestamp);
  }
  for(const source of sources) assert.ok(counts.get(source)?.size>=2,"missing source interval");
  const samples=expected.size;
  for(const entry of rows){
    const {row}=entry;
    if(row) assert.equal(row.kind,"TAG");
    const {source,tag,sample}=row ? {
      source:row.asset,tag:row.property,sample:{timestamp:row.time,value:row.value,quality:row.quality}
    }:entry;
    const id=key(source,tag,sample.timestamp);
    const point=expected.get(id);
    assert.ok(point,"unexpected or duplicate platform sample");
    assert.ok(point.quality===sample.quality && point.value===sample.value,"sample mismatch");
    expected.delete(id);
  }
  assert.equal(expected.size,0,"missing platform samples");
  return {sources:sources.length,samples};
}

export function validatePerformance(report,soak){
  const {plan,p95,accepted,persisted,metrics}=report;
  assert.ok([plan.points,plan.seconds,plan.p95ms].every(n=>Number.isSafeInteger(n)&&n>0));
  assert.ok(plan.seconds>1 && Number.isSafeInteger(accepted) && accepted===plan.points*plan.seconds);
  assert.ok(report.pass===true && report.errors===0 && persisted===accepted);
  assert.ok(metrics.history.backlog===0 && metrics.history.retries===0);
  assert.ok(Number.isFinite(p95)&&p95>=0&&p95<=plan.p95ms);
  assert.ok(soak.phase==="passed");
  assert.deepEqual(soak.completed,[2,8,24,72]);
  return {accepted,p95,hours:soak.completed};
}
