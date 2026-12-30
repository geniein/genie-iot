import {initializePKI} from "./identity.mjs";
import {setup} from "./agent/installer/setup.mjs";


import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn,execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";
import mqtt from "mqtt";
import { chromium } from "playwright-core";
import { testAdmin } from "./test-admin.mjs";

test("VSF 30 → Node-RED → MQTT → Java → asset UI",{
  skip:process.env.FLOW_INDUSTRIAL_TEST!=="1",timeout:200000
},async t=>{
  const dir=fs.mkdtempSync(".state-test-industrial-");
  const db=new URL(process.env.DATABASE_URL);
  const secret=()=>randomBytes(32).toString("hex");
  const file=(name,text)=>{
    const p=path.resolve(dir,name);
    fs.writeFileSync(p,text,{mode:0o600});
    return p;
  };
  const docker=(...args)=>execFileSync("docker",args,{encoding:"utf8"}).trim();
  const env={...process.env,FLOW_DATA_UNS:"true",STATE:dir,PORT:"43600",FLOW_DATA_TAG_DAYS:"1",FLOW_DATA_HISTORY_DAYS:"30",FLOW_DATA_HA:"false",FLOW_DATA_MQTT_CLIENT_ID:"",FLOW_DATA_SPOOL:path.resolve(dir,"industrial-spool"),
    FLOW_DATA_PORT:"43690",FLOW_DATA_KEY_FILE:file("key",secret()),
    FLOW_DATA_JDBC_URL:"jdbc:postgresql://"+db.host+db.pathname,
    FLOW_DATA_DB_USER:db.username,FLOW_DATA_DB_PASSWORD_FILE:file("db",db.password),
    FLOW_DATA_MQTT_PASSWORD_FILE:file("engine",secret())};
  let server,java,browser,broker,sender,red;
  const stop=async child=>{
    if(child?.exitCode===null&&!child.signalCode){
      const done=once(child,"exit");
      child.kill();
      await done;
    }
  };
  t.after(async()=>{
    await browser?.close();
    await sender?.endAsync(true);
    await stop(red);await stop(server);await stop(java);
    if(broker)docker("stop","-t","2",broker);
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const brokerDir=path.resolve(dir,"broker");
  fs.mkdirSync(brokerDir);
  for(const f of ["mosquitto.conf","acl"])fs.copyFileSync("data-platform/broker/"+f,brokerDir+"/"+f);
  const writePasswords=(entries)=>{
    fs.writeFileSync(brokerDir+"/passwords",entries+"\n",{mode:0o600});
    docker("run","--rm","-v",brokerDir+":/keys","eclipse-mosquitto:2","sh","-ec",
      "mosquitto_passwd -U /keys/passwords; chmod 644 /keys/passwords");
  };
  const enginePassword="engine:"+fs.readFileSync(env.FLOW_DATA_MQTT_PASSWORD_FILE,"utf8");
  writePasswords(enginePassword);
  broker=docker("run","--rm","-d","-p","127.0.0.1::1883","-v",brokerDir+":/mosquitto/config:ro","eclipse-mosquitto:2");
  const port=docker("port",broker,"1883/tcp").split(":").at(-1);
  env.FLOW_DATA_MQTT_URL="tcp://127.0.0.1:"+port;
  const start=()=>spawn("java",["-jar","data-platform/build/libs/flow-data-platform.jar"],{env,stdio:"inherit"});
  initializePKI(dir+"/pki","127.0.0.1");
  Object.assign(env,{FLOW_PKI_DIR:dir+"/pki",MQTT_BIND:"127.0.0.1",MQTT_TLS_PORT:"48631",
    EDITOR_TLS_PORT:"49631",FLOW_UNS_KEY_DIR:path.resolve(dir),FLOW_UNS_MQTT_URL:"mqtt://127.0.0.1:"+port});
  java=start();
  server=spawn(process.execPath,["server.mjs"],{env,stdio:["ignore","pipe","inherit"]});
  const key=await testAdmin(server,env);
  const base="http://127.0.0.1:"+env.PORT+"/";
  assert.ok(Math.abs((await (await fetch(base+"industrial-time")).json()).timestamp-Date.now())<5000);
  const api=async(body={},code=200)=>{
    const r=await fetch(base+"industrial",{method:"POST",headers:{Authorization:"Bearer "+key},body:JSON.stringify({team:"기본 팀",action:"view",...body})});
    const json=await r.json();
    assert.equal(r.status,code,JSON.stringify(json).slice(0,180));
    return json;
  };
  async function until(check){
    for(let i=0;i<155;i++){if(await check())return;await sleep(200);}
    throw Error("condition timed out");
  }
  const online=()=>until(async()=>{try{return (await api()).mqtt.state==="online";}catch{return false;}});
  await online();
  await api({team:"unknown"},403);
  browser=await chromium.launch({channel:"chrome"});
  const page=await browser.newPage({viewport:{width:1480,height:960}});
  page.setDefaultTimeout(9000);
  page.on("pageerror",e=>console.error(e.message));
  await page.goto(base+"#"+key);
  const click=name=>page.getByRole("button",{name,exact:true}).click();
  const fill=(name,v)=>page.getByLabel(name,{exact:true}).fill(v);
  await click("소스와 태그");
  await fill("소스 이름","VSF PLC");
  await click("소스 등록");
  await page.locator(".industrial code").waitFor();
  const source=(await api()).model.sources[0].id;


  const pw=secret();
  fs.appendFileSync(brokerDir+"/acl","\nuser "+source+"\ntopic read uns/v1/기본 팀/#\n");
  writePasswords(enginePassword+"\n"+source+":"+pw);
  docker("kill","--signal=HUP",broker);
  await sleep(500);
  const brokerUrl="mqtt://127.0.0.1:"+port;
  const opts={username:source,password:pw,reconnectPeriod:0,connectTimeout:3000};
  await assert.rejects(mqtt.connectAsync(brokerUrl,{...opts,password:secret()}));
  sender=await mqtt.connectAsync(brokerUrl,opts);
  file(source+".key",pw);
  const control=async(route,params)=>{
    const r=await fetch(base+route,{method:"POST",headers:{Authorization:"Bearer "+key},
      body:JSON.stringify({team:"기본 팀",...params})});
    const body=await r.json();
    assert.equal(r.status,200,route+" "+body.error);
    return body;
  };
  const invite=await control("provision",{action:"invite",name:"VSF Edge",app:"실습",group:"UNS"});
  fs.copyFileSync(dir+"/pki/ca.pem",dir+"/ca.pem");
  const managedDevice=await setup(dir,"127.0.0.1",invite.code,49631);
  const certDir=path.resolve(dir,"config");
  const nativeMessages=[];
  sender.on("message",(topic,payload)=>{if(topic.startsWith("uns/v1/")) nativeMessages.push([topic,JSON.parse(payload)]);});
  await sender.subscribeAsync("uns/v1/#",{qos:1});
  const edgeFlows=JSON.parse(fs.readFileSync("../virtual-simulator-factory/node-red/assembly-30.json"));
  const {mcRuntime}=await import("../virtual-simulator-factory/node-red/mc-runtime.js");
  const {buildFlow}=await import("../virtual-simulator-factory/node-red/assembly-flow.js");
  const equipment=await (await fetch("http://127.0.0.1:4400/api/mes?equipment=1")).json();
  const live=buildFlow({nodes:equipment.stations.map(s=>({...s,devices:s.apps.filter(a=>a.kind!=="plc")}))});
  for(const n of edgeFlows){
    const target=live.find(x=>x.id===n.id);
    assert.equal(n.type,target.type);
    for(const k of ["func","port","controllerPort","name"])if(target[k]!==n[k])n[k]=target[k];
  }
  const stations=edgeFlows.filter(n=>n.func?.startsWith('return (function collect(')&&/^\d\d /.test(n.name));
  assert.equal(stations.length,30);
  const fields=[["online","온라인"],["running","가동"],["occupied","점유"],["defects","불량 수"]];
  let revision=1;
  const edit=async(action,params)=>api({action,revision:revision++,...params});
  const folder="가상공장/의장",template="의장 공정";
  await edit("template",{name:template,fields:fields.map(([k,name])=>({name,type:k==="defects"?"NUMBER":"BOOLEAN",unit:k==="defects"?"건":""}))});
  await edit("unsFolder",{folder});
  const map=[];
  for(const [i,n] of stations.entries()){
    const name=n.name.replaceAll("·","-");
    const asset=(await edit("unsCreate",{folder,name,template})).assets.at(-1).name;
    const id=()=>randomBytes(8).toString("hex");
    const fn={id:id(),type:"function",name:name+" PLC → UNS",z:n.z,x:1800,y:6000+i*240,outputs:4,wires:[],func:'if(msg.payload.kind!=="plc")return null;return ["online","running","occupied","defects"].map(k=>({payload:msg.payload[k]}));'};
    n.wires[0].push(fn.id);
    edgeFlows.push(fn);
    for(const [j,[k,property]] of fields.entries()){
      const {tag}=(await edit("unsBind",{asset,property,source})).bindings.find(b=>b.asset===asset&&b.property===property);
      const out={id:id(),type:"flow uns out",z:n.z,source,tag,broker:"",name:name+" "+property,x:2240,y:fn.y+j*48,wires:[]};
      fn.wires.push([out.id]);edgeFlows.push(out);
      map.push({name,asset,property,tag,topic:"uns/v1/기본 팀/"+folder+"/"+name+"/"+property});
    }
  }
  console.log("model",map.length,JSON.stringify(edgeFlows).length);
  const mods=path.resolve(dir,fs.readFileSync(certDir+"/device.token","utf8").trim().slice(0,16),"node_modules");fs.mkdirSync(mods,{recursive:true});
  for(const root of ["/.node-red/node_modules","/Documents/dev/node/node-red/node_modules"]){
    const base=process.env.HOME+root;
    for(const m of fs.readdirSync(base).filter(x=>/^node-red-contrib-(ads-client|cip-ethernet-ip|mcprotocol|s7|modbus|opcua|open-protocol)$/.test(x)))fs.symlinkSync(base+"/"+m,mods+"/"+m);
  }
  const unsRed=spawn("agent/target/debug/flow-agent",[],{env:{PATH:path.dirname(mcRuntime())+":"+process.env.PATH,STATE:path.resolve(dir),
    MQTT_HOST:"127.0.0.1",MQTT_TLS_PORT:"48631",EDITOR_TLS_PORT:"49631",MQTT_CA:certDir+"/ca.pem",
    DEVICE_CERT:certDir+"/device.pem",DEVICE_KEY:certDir+"/device.key",DEVICE_TOKEN_FILE:certDir+"/device.token",
    RED_PORT:"43698"},stdio:"inherit"});
  try{
    await until(async()=>(await control("devices",{})).find(d=>d.id===managedDevice.id)?.online);
    const deviceState=async()=>(await control("devices",{})).find(d=>d.id===managedDevice.id);
    await control("approve-device",{id:managedDevice.id,expected:(await deviceState()).generation});
    await until(async()=> (await deviceState()).status==="실행 중");
    await control("uns-edge",{id:managedDevice.id,action:"assign",source,expected:"",read:true});
    await control("command",{id:managedDevice.id,action:"deploy",flows:edgeFlows});
    console.log("deploy",edgeFlows.length);
    await page.reload();await click("소스와 태그");await click("UNS 탐색기");
    await click(map[0].name);
    await until(()=>new Set(nativeMessages.map(x=>x[0])).size===120);
    await sleep(9000);
    console.log("mqtt",JSON.stringify((await api()).mqtt),new Set(nativeMessages.map(x=>x[0])).size,nativeMessages.length, nativeMessages.slice(0,2));
    console.log("missing",map.filter(m=>!nativeMessages.some(([t])=>t===m.topic)).slice(0,3));
    await sleep(3500);
    const rows=map.map(m=>{
      const samples=nativeMessages.filter(([topic,p])=>topic===m.topic&&p.state==="GOOD").map(x=>x[1]);
      return {...m,count:samples.length,sample:samples.at(-1)};
    });
    console.log("samples",rows[0],rows.at(-1));
    await page.screenshot({path:"recordings/vsf-live.png",fullPage:true});
    await click("점유");
    await page.getByText("MQTT 토픽 · Flow UNS In",{exact:true}).click();
    fs.mkdirSync("recordings",{recursive:true});
    await page.screenshot({path:"recordings/vsf-uns.png",fullPage:true});
    await click("다크 모드");
    await page.screenshot({path:"recordings/vsf-uns-dark.png",fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:"recordings/vsf-uns-mobile.png",fullPage:true});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.locator(".inspector").focus();
    await page.keyboard.press("Escape");
    assert.ok(await page.getByRole("button",{name:"점유",exact:true}).evaluate(el=>document.activeElement===el));
    const mobile=page.getByLabel("화면 이동",{exact:true});
    await mobile.selectOption({label:"설비 모델링"});
    await page.getByLabel("적용 설비 검색").fill("찾을 수 없는 설비");
    await page.getByText("일치하는 설비가 없습니다.",{exact:true}).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await mobile.selectOption({label:"UNS 탐색기"});
    await page.getByLabel("경로 검색").fill("없는 경로");
    await page.getByText("일치하는 경로가 없습니다.",{exact:true}).waitFor();
    await page.getByLabel("경로 검색").fill("");
    await page.setViewportSize({width:1480,height:960});
    await click("다크 모드");
    await click("설비 모델링");
    await page.getByText("의장 공정",{exact:true}).first().waitFor();
    await page.screenshot({path:"recordings/vsf-model.png",fullPage:true});
    await click("사용량 및 비용");
    await page.locator(".u-bars button").last().waitFor();
    await page.screenshot({path:"recordings/vsf-usage.png",fullPage:true});
    await click("설비 모델링");
    await page.getByLabel("적용 설비 검색").fill(map.at(-1).name);
    await page.locator(".assigned-list button").click();
    await page.locator(".asset-record h2").filter({hasText:map.at(-1).name}).waitFor();
    await sleep(1000);
    for(const m of rows){
      assert.ok(m.count>=2,m.topic);
      const history=await api({action:"history",kind:"PROPERTY",asset:m.asset,property:m.property});
      const raw=await api({action:"history",kind:"TAG",asset:source,property:m.tag});
      for(const points of [history,raw]){
        assert.ok(points.some(h=>h.row.time===m.sample.timestamp && h.row.value===m.sample.value && h.row.quality==='GOOD'),m.topic);
      }
      m.historyMatched=true;
    }
    const status=(await api()).mqtt.uns;
    console.log("final UNS",status);
    assert.equal(status.dropped,0);
    for(const name of new Set(rows.map(r=>r.name))){
      await click(name);
      await page.locator(".uns table tbody .good-i").nth(3).waitFor();
      assert.equal(await page.locator(".uns table tbody .good-i").count(),4,name);
    }
    assert.equal(await page.locator(".uns table tbody .good-i").count(),4);
    fs.writeFileSync("recordings/vsf-results.json",JSON.stringify(rows,null,2));
    console.log("verified",rows.length);
  }catch(e){
    console.log("failure",e.message.slice(0,350),nativeMessages.length);
    const d=(await control("devices",{})).find(x=>x.id===managedDevice.id);
    console.log(d?.status,JSON.stringify(d?.logs)?.slice(-3800),d?.failure);
    await page.screenshot({path:"/tmp/vsf-fail.png"});throw e;
  }finally{await stop(unsRed);}
});
