"use strict";
const fs=require("node:fs/promises");
const path=require("node:path");
const {createHash,randomUUID}=require("node:crypto");

// Only the operator can select the time origin. Never trust URLs from messages.
function clock(origin,warn){
  if(!origin) return {now:Date.now,close(){}};
  const url=new URL("/industrial-time",origin);
  if(url.protocol!=="https:" && !(url.protocol==="http:" && url.hostname==="127.0.0.1"))
    throw Error("시각 서버는 HTTPS 또는 로컬 주소가 필요합니다.");
  let offset=0;
  async function sync(){
    try{
      const start=Date.now();
      const res=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(2000)});
      const {timestamp}=await res.json();
      const end=Date.now();
      const delta=Math.round(timestamp-(start+end)/2);
      if(!res.ok||!Number.isSafeInteger(timestamp)||end<start||end-start>1500||Math.abs(delta)>300000)
        throw Error("시각 응답 범위 초과");
      offset=delta;
    }catch{warn("시각 동기화 실패 · 기존 보정값 유지");}
  }
  const timer=setInterval(sync,60000);
  timer.unref();
  return {ready:sync(),now:()=>Date.now()+offset,close:()=>clearInterval(timer)};
}

function spool(root,key,link,warn,confirmId){
  const ackTopic=link.topic.replace(/\/telemetry$/,"/stored");
  let receipt;
  if(confirmId) link.broker.subscribe(ackTopic,{qos:1},(topic,payload,packet)=>{
    if(topic===ackTopic&&!packet?.retain&&payload.length===64&&receipt?.id===payload.toString()) receipt.resolve();
  },confirmId);
  const dir=path.join(root,"flow-outbox",createHash("sha256").update(key).digest("hex"));
  let closed=false,busy=false,sequence=0,queue=[],waiting=0,bytes=0;
  const ready=(async()=>{
    await fs.mkdir(dir,{recursive:true,mode:0o700});
    queue=(await fs.readdir(dir)).filter(f=>/^\d{16}\.json$/.test(f)).sort();
    sequence=Number(queue.at(-1)?.slice(0,16)||0);
    for(const file of queue) bytes+=(await fs.stat(path.join(dir,file))).size;
  })();
  let writes=ready.catch(e=>warn(e.message));
  async function drain(){
    if(closed||busy||link.broker.connected===false||!queue.length)return;
    busy=true;
    try{
      await ready;
      const file=path.join(dir,queue[0]);
      const payload=await fs.readFile(file,"utf8");
      if(closed||link.broker.connected===false)return;
      await new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>reject(Error(confirmId?"DB 저장 확인 지연":"MQTT 수신 확인 지연")),30000);
        timeout.unref();
        const finish=err=>{clearTimeout(timeout);if(err)reject(err);else resolve();};
        if(confirmId) receipt={id:createHash("sha256").update(payload).digest("hex"),resolve:()=>finish(),cancel:()=>finish()};
        const topic=confirmId?link.topic.replace(/\/telemetry$/,"/confirmed"):link.topic;
        try{
          link.broker.publish({topic,payload,qos:1,retain:false},err=>{
            if(err||!confirmId)finish(err);
          });
        }catch(e){finish(e);}
      });
      if(closed)return;
      await fs.unlink(file);
      queue.shift();
      bytes-=Buffer.byteLength(payload);
      setImmediate(drain);
    }catch(e){warn(e.message);}
    finally{receipt=null;busy=false;}
  }
  const timer=setInterval(drain,1000);
  timer.unref();
  ready.then(drain,()=>{});
  return {
    put(payload){
      if(closed||waiting>=128)return Promise.reject(Error("전송 대기열 쓰기 한도 초과"));
      waiting++;
      const write=writes.then(async()=>{
        await ready;
        const size=Buffer.byteLength(payload);
        if(queue.length>=10000||bytes+size>64*1024*1024)throw Error("전송 대기열 용량 초과");
        const file=String(++sequence).padStart(16,"0")+".json";
        const tmp=path.join(dir,randomUUID()+".tmp");
        await fs.writeFile(tmp,payload,{flag:"wx",mode:0o600,flush:true});
        await fs.rename(tmp,path.join(dir,file));
        queue.push(file);
        bytes+=size;
        drain();
      }).finally(()=>waiting--);
      writes=write.catch(()=>{});
      return write;
    },
    async close(){
      closed=true;clearInterval(timer);
      if(confirmId)link.broker.unsubscribe(ackTopic,confirmId);
      receipt?.cancel();
      await writes;
    }
  };
}
module.exports={clock,spool};
