import {test} from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import install from "./node-red-flow-platform/industrial.js";

function fixture(uns){
  const types={},sent=[],published=[];
  let receive;
  const source="00000000-0000-0000-0000-000000000001";
  const mqtt={
    register(){},subscribe(topic,options,fn){receive=(p,packet={})=>fn(topic,Buffer.from(JSON.stringify(p)),packet);},
    publish(packet,done){published.push(packet);done();}
  };
  install({nodes:{
    registerType(name,type){types[name]=type;},
    createNode(node){Object.assign(node,{on:EventEmitter.prototype.on,send:msg=>sent.push(msg),error:e=>{throw e;}});},
    getNode:()=>mqtt
  }});
  if(uns)new types["flow uns in"](uns);
  else new types["flow property in"]({source});
  const out=new types["flow tag out"]({source,tag:"D100"});
  return {receive,sent,published,input:msg=>new Promise((res,rej)=>
    EventEmitter.prototype.emit.call(out,"input",msg,null,e=>e?rej(e):res()))};
}
test("M101 batch validation and fixed topic",async()=>{
  const {input,published}=fixture();
  await input({topic:"override",payload:[{tag:"A",value:12},{tag:"B",value:false}]});
  assert.match(published[0].topic,/^flow\/v1\/[a-f0-9-]+\/telemetry$/);
  assert.equal(JSON.parse(published[0].payload).points[1].value,false);
  await assert.rejects(input({payload:[{tag:"A",value:1},{tag:"A",value:2}]}));
  assert.equal(published.length,1);
});
test("M102 expiry, duplicate, out-of-order and loop filter",async()=>{
  const {input,receive,sent,published}=fixture();
  const point={asset:"C1",property:"T",value:75.2,timestamp:Date.now()-10000,expires:Date.now()-100,state:"GOOD"};
  receive(point);
  receive(point);
  receive({...point,timestamp:point.timestamp-1});
  assert.equal(sent.length,1);
  assert.equal(sent[0][1].quality,"STALE");
  await assert.rejects(input(sent[0][1]));
  assert.equal(published.length,0);
});

test("M103 inputs can advance independently at the same maximum time",()=>{
  const {receive,sent}=fixture();
  const now=Date.now();
  const p={asset:"C1",property:"mean",state:"GOOD",timestamp:now,expires:now+30000,value:10};
  receive({...p,times:[now-3,now]});
  receive({...p,times:[now-1,now],value:11});
  receive({...p,times:[now-3,now]});
  assert.equal(sent.length,2);
  assert.equal(sent[1][0].payload,11);
});

import edge from "./node-red-flow-platform/edge.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import {setTimeout as wait} from "node:timers/promises";

test("M119 offline spool survives restart and waits for acknowledgement",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"flow-outbox-"));
  const calls=[],warnings=[];
  const link={topic:"test",broker:{connected:false,publish(p,done){calls.push({p,done});}}};
  let spool=edge.spool(root,"test",link,e=>warnings.push(e));
  t.after(async()=>{await spool.close();await fs.rm(root,{recursive:true,force:true});});
  await Promise.all([spool.put("one"),spool.put("two")]);
  await spool.close();
  assert.equal(calls.length,0);
  link.broker.connected=true;
  spool=edge.spool(root,"test",link,e=>warnings.push(e));
  const until=async fn=>{for(let i=0;i<150;i++){if(fn())return;await wait(20);}assert.fail("queue timeout");};
  await until(()=>calls.length===1);
  assert.equal(calls[0].p.payload,"one");
  calls[0].done(Error("offline"));
  await until(()=>calls.length===2);
  assert.equal(calls[1].p.payload,"one");
  calls[1].done();
  await until(()=>calls.length===3);
  assert.equal(calls[2].p.payload,"two");
  calls[2].done();
  await wait(100);
  assert.deepEqual(warnings,["offline"]);
  assert.equal((await fs.readdir(root,{recursive:true})).filter(f=>f.endsWith(".json")).length,0);
});

test("M120 bounded midpoint clock correction",async t=>{
  let delta=30000;
  const server=http.createServer((req,res)=>res.end(JSON.stringify({timestamp:Date.now()+delta})));
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>server.close());
  for(const skew of [30000,400000]){
    delta=skew;
    const warnings=[];
    const clock=edge.clock("http://127.0.0.1:"+server.address().port,e=>warnings.push(e));
    await clock.ready;
    clock.close();
    assert.ok(Math.abs(clock.now()-Date.now()-(skew===30000?30000:0))<1000);
    assert.equal(warnings.length,Number(skew>300000));
  }
});

test("M121–122 only explicitly registered live service requests reach the flow once",()=>{
  const types={},sent=[];
  let receive;
  const mqtt={register(){},subscribe(topic,opts,fn){
    receive=(msg,retain=false)=>fn(topic,Buffer.from(JSON.stringify(msg)),{retain});
  }};
  install({nodes:{
    registerType(name,ctor){types[name]=ctor;},
    createNode(node){Object.assign(node,{on:EventEmitter.prototype.on,send:m=>sent.push(m),error:e=>{throw e;}});},
    getNode:()=>mqtt
  }});
  const config={broker:"mqtt",source:crypto.randomUUID(),asset:"A",service:"double"};
  new types["flow service in"](config);
  const call={id:crypto.randomUUID(),asset:"A",service:"double",argument:5,expires:Date.now()+15000};
  receive({...call,asset:"B"});
  receive({...call,service:"other"});
  receive({...call,expires:Date.now()-1});
  receive({...call,argument:"5"});
  receive(call,true);
  assert.equal(sent.length,0);
  receive(call);receive(call);
  assert.equal(sent.length,1);
  assert.equal(sent[0].payload,5);
  assert.equal(sent[0].flowRequest.source,config.source);
});

test("M149 broker PUBACK, retained or wrong receipts do not clear durable queue",async t=>{
  const {createHash}=await import("node:crypto");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"flow-receipt-"));
  let callback,sent;
  const link={topic:"flow/v1/example/telemetry",broker:{
    connected:true,subscribe(topic,opts,fn){callback=fn;},unsubscribe(){},
    publish(packet,done){sent=packet;done();}
  }};
  const spool=edge.spool(root,"example",link,()=>{},"node");
  t.after(async()=>{await spool.close();await fs.rm(root,{recursive:true,force:true});});
  const count=async()=>(await fs.readdir(root,{recursive:true})).filter(n=>n.endsWith(".json")).length;
  await spool.put("sample");
  for(let i=0;i<100&&!sent;i++)await wait(10);
  assert.equal(sent.topic,"flow/v1/example/confirmed");
  const ack=Buffer.from(createHash("sha256").update("sample").digest("hex"));
  callback("flow/v1/example/stored",ack,{retain:true});
  callback("flow/v1/other/stored",ack,{});
  callback("flow/v1/example/stored",Buffer.alloc(64),{});
  await wait(60);
  assert.equal(await count(),1);
  callback("flow/v1/example/stored",ack,{});
  for(let i=0;i<100&&await count();i++)await wait(10);
  assert.equal(await count(),0);
});

test("Flow UNS Out keeps its configured source and binding when the message supplies routing fields",async()=>{
  const source="00000000-0000-0000-0000-000000000001",tag="UNS."+source;
  const types={},published=[];
  const broker={register(){},publish(packet,done){published.push(packet);done();}};
  install({nodes:{registerType(name,type){types[name]=type;},getNode:()=>broker,
    createNode(node){Object.assign(node,{on:EventEmitter.prototype.on,error:e=>{throw e;}});}}});
  const out=new types["flow uns out"]({source,tag});
  const send=payload=>new Promise((res,rej)=>EventEmitter.prototype.emit.call(out,"input",
    {topic:"other",tag:"D2",source:"other",payload},null,e=>e?rej(e):res()));
  await send(12.5);
  await assert.rejects(send([{tag:"D2",value:25}]));
  assert.equal(published.length,1);
  assert.equal(published[0].topic,"flow/v1/"+source+"/telemetry");
  assert.deepEqual(JSON.parse(published[0].payload).points,[{tag,value:12.5,quality:"GOOD"}]);
});

test("M162 UNS In validates topic, identity, expiry and feedback",async()=>{
  const config={topic:"uns/v1/팀/라인/펌프/진동",uid:"pump-id",property:"진동",broker:"external"};
  assert.throws(()=>fixture({...config,topic:"uns/v1/팀/#"}));
  const {receive,sent,input,published}=fixture(config);
  const now=Date.now();
  const p={uid:config.uid,asset:"pump",property:"진동",value:12.5,state:"GOOD",timestamp:now,expires:now+30000};
  receive(p,{retain:true});
  receive({...p,uid:"wrong"});
  receive({...p,property:"other"});
  assert.equal(sent.length,0);
  assert.throws(()=>receive({...p,timestamp:"bad"}));
  receive({...p,timestamp:now-100,expires:now-1});
  receive(p);
  receive(p);
  assert.equal(sent.length,2);
  assert.equal(sent[0][1].quality,"STALE");
  assert.equal(sent[1][0].payload,12.5);
  await assert.rejects(input(sent[1][0]));
  assert.equal(published.length,0);
});
