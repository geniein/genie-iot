import net from "node:net";
import test from "node:test";

import {execFileSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import mqtt from "mqtt";
import {setTimeout as sleep} from "node:timers/promises";

test("M127 persistent subscription survives a clean Mosquitto container replacement",{
  skip:process.env.FLOW_INDUSTRIAL_TEST!=="1",timeout:40000
},async t=>{
  const dir=fs.mkdtempSync(path.resolve(".state-broker-"));
  const id="lab-"+randomUUID(),source=randomUUID();
  const docker=(...args)=>execFileSync("docker",args,{encoding:"utf8"}).trim();
  const env={...process.env,FLOW_LOCAL_BROKER_NAME:id,FLOW_LOCAL_BROKER_DIR:dir,FLOW_LOCAL_BROKER_PORT:"0"};
  const broker=(...args)=>execFileSync("sh",["data-platform/broker/local.sh",...args],{env,encoding:"utf8"});
  const clients=[];
  t.after(async()=>{
    for(const c of clients)await c.endAsync(true);
    try{docker("rm","-f",id);}finally{
      docker("volume","rm",id+"-data");
      fs.rmSync(dir,{recursive:true,force:true});
    }
  });
  async function start(){
    broker("start");
    const port=Number(docker("port",id,"1883/tcp").split(":").at(-1));
    for(let attempt=0;attempt<40;attempt++){
      const ready=await new Promise(resolve=>{
        const probe=net.connect(port,"127.0.0.1");
        probe.on("connect",()=>{probe.destroy();resolve(true);});
        probe.on("error",()=>resolve(false));
      });
      if(ready)return;
      await sleep(150);
    }
    throw Error("Broker not ready");
  }
  async function connect(username,opts={}){
    const port=docker("port",id,"1883/tcp").split(":").at(-1);
    const password=fs.readFileSync(path.join(dir,username+".key"),"utf8").trim();
    const client=await mqtt.connectAsync("mqtt://127.0.0.1:"+port,{username,password,reconnectPeriod:0,connectTimeout:3000,...opts});
    clients.push(client);
    return client;
  }
  await start();broker("source",source);
  broker("grant",source,"기본 팀");
  await sleep(500);
  const session={clientId:id,clean:false};
  const topic="flow/v1/"+source+"/telemetry";
  const receiver=await connect("engine",session);
  await receiver.subscribeAsync(topic,{qos:1});
  await receiver.endAsync();
  clients.pop();
  const sender=await connect(source);
  await sender.publishAsync(topic,"queued",{qos:1});
  await sender.endAsync();
  clients.pop();
  broker("revoke",source);
  broker("stop");
  await start();
  const port=docker("port",id,"1883/tcp").split(":").at(-1);
  const resumed=mqtt.connect("mqtt://127.0.0.1:"+port,{...session,username:"engine",
    password:fs.readFileSync(path.join(dir,"engine.key"),"utf8").trim(),reconnectPeriod:0});
  clients.push(resumed);
  await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error("missing offline message")),6000);
    resumed.on("error",err=>{clearTimeout(timeout);reject(err);});
    resumed.on("message",(key,data)=>{
      clearTimeout(timeout);
      if(key===topic && data.toString()==="queued")resolve();else reject(Error("unexpected packet"));
    });
  });
});
