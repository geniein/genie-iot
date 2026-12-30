import fs from "node:fs";
import path from "node:path";
import { spawn,execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { dataStatus } from "./data-status.mjs";

export const jar="data-platform/build/libs/flow-data-platform.jar";
export const industrialFiles=[jar,"data-platform/archive.sh","data-platform/broker/acl",
  "data-platform/broker/local.sh","data-platform/broker/mosquitto.conf",
  ...["package.json","industrial.js","industrial.html","edge.js"].map(name=>"node-red-flow-platform/"+name)];

export function configureIndustrial(home,env){
  const dir=path.join(home,".secrets","industrial");
  const external=Boolean(env.FLOW_DATA_MQTT_URL);
  if(external&&!env.FLOW_DATA_MQTT_PASSWORD_FILE)throw Error("외부 MQTT 비밀번호 파일이 필요합니다.");
  const localPort=env.FLOW_LOCAL_BROKER_PORT||"3600";
  Object.assign(env,{
    FLOW_LOCAL_BROKER_DIR:dir,
    FLOW_LOCAL_BROKER_NAME:env.COMPOSE_PROJECT_NAME+"-industrial",
    FLOW_LOCAL_BROKER_PORT:localPort,
    FLOW_DATA_KEY_FILE:path.join(dir,"service.key"),
    FLOW_DATA_DB_PASSWORD_FILE:path.join(dir,"database.key"),
    FLOW_DATA_DB_USER:"flow",
    FLOW_DATA_JDBC_URL:"jdbc:postgresql://127.0.0.1:55432/flow",
    FLOW_DATA_SPOOL:path.join(home,".state","industrial-spool"),
    FLOW_DATA_MQTT_CLIENT_ID:env.FLOW_DATA_MQTT_CLIENT_ID||env.COMPOSE_PROJECT_NAME,
  });
  if(!external)Object.assign(env,{
    FLOW_DATA_UNS:env.FLOW_DATA_UNS||"true",
    FLOW_DATA_MQTT_URL:"tcp://127.0.0.1:"+localPort,
    FLOW_DATA_MQTT_PASSWORD_FILE:path.join(dir,"engine.key"),
  });
  return !external;
}

export function localBroker(cwd,env,...args){
  execFileSync("sh",["data-platform/broker/local.sh",...args],{cwd,env,stdio:"inherit"});
}

export async function runKit(cwd,env,industrial,local){
  const children=[];
  let stopping=false,broker=false;
  function stop(){
    stopping=true;
    for(const {child} of children)if(child.exitCode===null&&!child.signalCode)child.kill("SIGTERM");
  }
  function launch(cmd,args){
    const child=spawn(cmd,args,{cwd,env,stdio:"inherit"});
    const done=new Promise(resolve=>{
      child.once("error",err=>{console.error(err.message);resolve(1);});
      child.once("exit",(code,signal)=>resolve(code??(stopping&&signal==="SIGTERM"?0:1)));
    });
    const item={child,done};
    children.push(item);
    return item;
  }
  process.once("SIGTERM",stop);
  process.once("SIGINT",stop);
  try{
    if(industrial){
      fs.mkdirSync(env.FLOW_LOCAL_BROKER_DIR,{recursive:true,mode:0o700});
      if(!fs.existsSync(env.FLOW_DATA_KEY_FILE))
        fs.writeFileSync(env.FLOW_DATA_KEY_FILE,randomBytes(32).toString("hex"),{flag:"wx",mode:0o600});
      const temp=env.FLOW_DATA_DB_PASSWORD_FILE+".tmp";
      fs.writeFileSync(temp,env.POSTGRES_PASSWORD,{mode:0o600,flush:true});
      fs.renameSync(temp,env.FLOW_DATA_DB_PASSWORD_FILE);
      if(local){localBroker(cwd,env,"start");broker=true;}
      const engine=launch("java",["-jar",jar]);
      const deadline=Date.now()+60000;
      while(!stopping){
        if(engine.child.exitCode!==null||engine.child.signalCode||!engine.child.pid)throw Error("Java 엔진 시작 실패");
        const status=await dataStatus(env);
        if(status.state==="online"&&status.mqtt==="online")break;
        if(Date.now()>deadline)throw Error("산업 엔진 또는 MQTT 준비 시간 초과");
        await sleep(300);
      }
    }
    if(stopping)return;
    launch(process.execPath,["server.mjs"]);
    const code=await Promise.race(children.map(x=>x.done));
    process.exitCode=stopping?0:code||1;
  } finally{
    stop();
    const timeout=setTimeout(()=>{for(const {child} of children)if(child.exitCode===null)child.kill("SIGKILL");},30000);
    await Promise.all(children.map(x=>x.done));
    clearTimeout(timeout);
    if(broker)localBroker(cwd,env,"stop");
  }
}
