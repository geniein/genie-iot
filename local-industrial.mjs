import {configureIndustrial,runKit} from "./kit-industrial.mjs";
import {existsSync} from "node:fs";
import {createServer} from "node:net";

if(existsSync(".env"))process.loadEnvFile();
const env={...process.env};
if(env.DATABASE_URL||!env.POSTGRES_PASSWORD)
  throw Error("로컬 Compose DB 전용입니다. DATABASE_URL과 .env의 POSTGRES_PASSWORD 설정을 확인하세요.");
env.COMPOSE_PROJECT_NAME ||= "flow-platform";
env.FLOW_DATA_PORT ||= "3500";
const local=configureIndustrial(process.cwd(),env);
if(local)env.FLOW_UNS_MQTT_URL ||= "mqtt://127.0.0.1:"+env.FLOW_LOCAL_BROKER_PORT;
for(const port of [env.PORT||3100,env.FLOW_DATA_PORT,...(local?[env.FLOW_LOCAL_BROKER_PORT]:[])]){
  await new Promise((resolve,reject)=>{
    const s=createServer();
    s.once("error",()=>reject(Error(port+" 포트가 사용 중입니다. 기존 서버를 먼저 종료하세요.")));
    s.listen(Number(port),"127.0.0.1",()=>s.close(resolve));
  });
}
await runKit(process.cwd(),env,true,local);
