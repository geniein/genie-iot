import {spawn,execFileSync} from "node:child_process";
import {once} from "node:events";
import {randomBytes} from "node:crypto";
import {setTimeout as sleep} from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

function option(key,fallback,max) {
  const v=Number(process.env["FLOW_BENCH_"+key]??fallback);
  if (!Number.isSafeInteger(v)||v<1||v>max) throw Error("Invalid parameter "+key);
  return v;
}
const plan={points:option("POINTS",1000,100000),batch:option("BATCH",100,500),
  seconds:option("SECONDS",20,300),clients:option("CLIENTS",4,32),p95ms:option("P95_MS",250,10000)};
const check=process.argv[2]==="--check" || (process.argv[2]==="--isolated" && process.env.FLOW_BENCH_MODE==="check");
if(check) Object.assign(plan,{points:1,batch:1,seconds:1,clients:1,p95ms:10000});
const count=Math.ceil(plan.points*plan.seconds/plan.batch);
if(count>200000 || plan.points*plan.seconds>3000000) throw Error("Plan exceeds local lab bounds");
if(!check && process.argv[2]!=="--run" && process.argv[2]!=="--isolated"){
  console.log(JSON.stringify({dryRun:true,plan,batches:count},null,2));
} else if(process.argv[2]==="--run" || process.argv[2]==="--check"){
  execFileSync("sh",["data-platform/test-lab.sh","benchmark"],{stdio:"inherit",env:{...process.env,FLOW_BENCH_MODE:check?"check":"run"}});
} else {
  if(process.env.FLOW_DISPOSABLE_LAB!=="1" || (!check && process.env.FLOW_BENCH_MODE!=="run"))throw Error("Disposable DB required");
  const db=new URL(process.env.DATABASE_URL);
  if(db.hostname!=="127.0.0.1" || db.username!=="postgres")throw Error("Invalid DB");
  const root=fs.mkdtempSync(".state-test-benchmark-");
  const key=randomBytes(32).toString("hex");
  const file=(name,data)=>{
    const p=path.resolve(root,name);
    fs.writeFileSync(p,data,{mode:0o600});
    return p;
  };
  const env={PATH:process.env.PATH,HOME:process.env.HOME,STATE:root,
    FLOW_DATA_KEY_FILE:file("token",key),FLOW_DATA_PORT:"43695",
    FLOW_DATA_JDBC_URL:"jdbc:postgresql://"+db.host+db.pathname,FLOW_DATA_DB_USER:db.username,
    FLOW_DATA_DB_PASSWORD_FILE:file("password",db.password)};
  const child=spawn("java",["-jar","data-platform/build/libs/flow-data-platform.jar"],{env,stdio:"inherit"});
  const closed=once(child,"close");
  let stopped=false;
  for(const sig of ["SIGINT","SIGTERM"]) process.once(sig,()=>{stopped=true;child.kill();});
  const call=async(route,data)=>{
    const res=await fetch("http://127.0.0.1:43695/internal/v1/"+route,{
      method:data?"POST":"GET",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},
      body:data?JSON.stringify(data):undefined,signal:AbortSignal.timeout(10000)});
    if (!res.ok)throw Error(String(res.status));
    return res.json();
  };
  try {
    for(let i=0;i<100&&!stopped;i++){
      if(await call("status").catch(()=>null))break;
      await sleep(150);
    }
    const metrics=async()=> (await call("models",{team:"lab",action:"view"})).metrics;
    await metrics();
    const latencies=[];
    let accepted=0,errors=0,idx=0,peakBytes=0,peakHeap=0;
    const start=performance.now();
    const workers=Array.from({length:plan.clients},async(_,n)=>{
      let previous=0;
      while(!stopped){
        const i=idx++;
        if(i>=count)break;
        const due=start+1000*i*plan.batch/plan.points;
        if(due>performance.now())await sleep(due-performance.now());
        if(stopped || performance.now()>start+plan.seconds*1000)break;
        const timestamp=Math.max(Date.now(),previous+1);
        previous=timestamp;
        const points=Array.from({length:Math.min(plan.batch,plan.seconds*plan.points-i*plan.batch)},
          (_,j)=>({tag:"T"+j,value:i,quality:"GOOD"}));
        const sent=performance.now();
        try {
          const res=await call("batches",{team:"lab",source:"sim"+n,timestamp,points});
          latencies.push(performance.now()-sent);
          accepted+=res.updated;
        }catch{errors++;}
      }
    });
    let active=true;
    const monitor=(async()=>{
      while(active&&!stopped){
        const m=await metrics().catch(()=>null);
        if(m){peakBytes=Math.max(peakBytes,m.history.bytes);peakHeap=Math.max(peakHeap,m.heap);}
        await sleep(500);
      }
    })();
    await Promise.all(workers);
    active=false;
    const end=performance.now();
    await monitor;
    if(stopped)throw Error("Cancelled");
    let m=await metrics();
    while(m.history.backlog && performance.now()-end<30000){await sleep(200);m=await metrics();}
    const sql=new pg.Client({connectionString:process.env.DATABASE_URL});
    let persisted;
    try {
      await sql.connect();
      persisted=Number((await sql.query("SELECT count(*) FROM flow_industrial.history WHERE team='lab' AND kind='TAG'")).rows[0].count);
    } finally {await sql.end();}
    latencies.sort((a,b)=>a-b);
    const p=n=>latencies[Math.ceil(n*latencies.length)-1]??null;
    const pass=!errors && accepted===plan.points*plan.seconds && persisted===accepted &&
      !m.history.backlog && !m.history.retries && p(.95)!==null && p(.95)<=plan.p95ms;
    const report={plan,pass,accepted,persisted,errors,pointsPerSecond:accepted/Math.max(plan.seconds,(end-start)/1000),
      p50:p(.5),p95:p(.95),p99:p(.99),drainMs:performance.now()-end,peakBytes,peakHeap,metrics:m};
    if (check) console.log({functionalCheck:true,accepted,persisted,pass});
    else {
    fs.mkdirSync("recordings",{recursive:true});
    fs.writeFileSync("recordings/m108-"+Date.now()+".json",JSON.stringify(report,null,2));
    console.log(report);
    }
    if(!pass)process.exitCode=1;
  }finally{
    child.kill();
    await closed;
    fs.rmSync(root,{recursive:true,force:true});
  }
}
