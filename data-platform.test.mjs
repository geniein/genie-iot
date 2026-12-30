import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { dataStatus } from "./data-status.mjs";

test("M93–94 Java service boundary and latest values", {timeout:45000}, async t => {
  const dir = fs.mkdtempSync(".state-test-data-");
  const key = randomBytes(32).toString("hex");
  const file = path.resolve(dir,"token");
  fs.writeFileSync(file,key,{mode:0o600});
  const env = { FLOW_DATA_PORT:"43593", FLOW_DATA_KEY_FILE:file, FLOW_DATA_MAX_TAGS:"2" };
  const child = spawn("java",["-jar","data-platform/build/libs/flow-data-platform.jar"],{
    env:{PATH:process.env.PATH,HOME:process.env.HOME,...env},stdio:"inherit"
  });
  const closed = once(child,"close");
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await closed;
    fs.rmSync(dir,{recursive:true,force:true});
  });
  assert.equal((await dataStatus({})).state,"disabled");
  for (let n=0; n<100 && child.exitCode===null; n++) {
    if ((await dataStatus(env)).state==="online") break;
    await wait(150);
  }
  assert.equal((await dataStatus(env)).state,"online");
  const base = "http://127.0.0.1:43593/internal/v1/";
  const headers = {Authorization:"Bearer "+key,"Content-Type":"application/json"};
  assert.equal((await fetch(base+"status")).status,401);
  const point = {tag:"D100",value:75.2,quality:"GOOD"};
  const batch = {team:"기본 팀",source:"PLC01",timestamp:Date.now(),points:[point]};
  const send = b => fetch(base+"batches",{headers,method:"POST",body:JSON.stringify(b)});
  const read = team => fetch(base+"latest?"+new URLSearchParams({team,source:"PLC01",tag:"D100"}),{headers});
  for(const invalid of [
    {...batch,unexpected:true}, {...batch,timestamp:String(batch.timestamp)},
    {...batch,timestamp:batch.timestamp+0.5}, {...batch,timestamp:null},
    {...batch,points:[{...point,quality:0}]}
  ]) assert.equal((await send(invalid)).status,400);
  assert.equal((await fetch(base+"batches",{headers,method:"POST",body:JSON.stringify(batch)+" {}"})).status,400);
  assert.equal((await send({...batch,points:[point,point]})).status,400);
  assert.equal((await send({...batch,points:[{...point,quality:"UNKNOWN"}]})).status,400);
  assert.equal((await send({...batch,points:[{...point,value:"a".repeat(270000)}]})).status,413);
  assert.equal((await dataStatus(env)).tags,0);
  assert.deepEqual(await (await send(batch)).json(),{updated:1,ignored:0});
  assert.equal((await read("other")).status,404);
  assert.equal((await send({...batch,team:"other"})).status,200);
  assert.equal((await send({...batch,timestamp:batch.timestamp+1,points:[{...point,value:80},{...point,tag:"D101"}]})).status,507);
  assert.equal((await (await send(batch)).json()).ignored,1);
  assert.equal((await (await send({...batch,timestamp:batch.timestamp-1})).json()).ignored,1);
  assert.equal((await (await read(batch.team)).json()).value,75.2);
  assert.equal((await dataStatus(env)).ignored,2);
  fs.writeFileSync(file,randomBytes(32).toString("hex"));
  assert.equal((await dataStatus(env)).state,"auth");
  child.kill();
  await closed;
  assert.equal((await dataStatus(env)).state,"offline");
});

test("M153 path candidates require matching team, enabled output and fresh applied report",async()=>{
  const {pathDevices}=await import("./data-status.mjs");
  const node={type:"flow tag out",source:"s",z:"tab"};
  const device={name:"pump",team:"t",id:"a",generation:3,running:true,versions:[{flows:[node]}]};
  const devices=[device,{...device,team:"other"},{...device,id:"b",versions:[{flows:[{...node,d:true}]}]},
    {...device,id:"c",versions:[{flows:[node,{id:"tab",type:"tab",disabled:true}]}]}];
  const report={seen:1000,current:1,applied:3,status:"실행 중",logs:"private"};
  const reports=new Map([["a",report]]);
  const inspect=(now=1100)=>pathDevices(devices,reports,"t","s",now);
  assert.deepEqual(inspect(),[{name:"pump",seen:1000,online:true,applied:true,running:true,editorChanged:false}]);
  assert.equal(inspect(9000)[0].running,false);
  report.applied=2;
  assert.equal(inspect()[0].applied,false);
  assert.deepEqual(pathDevices(devices,reports,"t","other"),[]);
  devices.push({...device,id:"second"});
  assert.equal(inspect().length,2);
  assert.equal(inspect()[1].online,false);
});

test("M163 Edge profile restricts team, protocol, source and opt-in reads",async()=>{
  const {edgeProfile}=await import("./data-status.mjs");
  const source="a",tag="UNS."+"1".repeat(36);
  const model={sources:[{id:source,enabled:true}],assets:[{name:"pump",uid:"id"}],
    bindings:[{source,tag,asset:"pump",property:"rpm"}],formulas:[{asset:"pump",property:"speed"}]};
  const make=(changes={})=>edgeProfile({team:"팀",source,url:"mqtts://factory",password:"test",...changes},
    "팀",model,{pump:"라인/펌프"});
  assert.deepEqual(make().paths.map(x=>x.topic),[null]);
  assert.deepEqual(make({read:true}).paths.map(x=>x.topic),["uns/v1/팀/라인/펌프/rpm","uns/v1/팀/라인/펌프/speed"]);
  for(const bad of [{team:"다른 팀"},{source:"b"},{url:"mqtt://factory"},{url:"mqtts://a:b@factory"}])
    assert.throws(()=>make(bad));
  model.sources[0].enabled=false;
  assert.throws(()=>make());
});
