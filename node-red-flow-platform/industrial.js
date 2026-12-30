"use strict";
const edge=require("./edge");
// Managed clients use industrial credentials only. Never serialize credentials into a flow.
function managedBroker(profile){
  const url=new URL(profile.url);
  if((url.protocol!=="mqtts:" && !(url.protocol==="mqtt:" && url.hostname==="127.0.0.1")) ||
      url.username||url.password||url.search||url.hash)throw Error("산업 MQTT 주소를 확인하세요.");
  const mqtt=require("node:module").createRequire(require.main.filename)("mqtt");
  const listeners=new Map(), nodes=new Set();
  let client;
  function update(online){
    for(const node of nodes)node.status({fill:online?"green":"red",shape:"dot",text:online?"UNS 연결됨":"UNS 대기"});
  }
  function start(){
    client=mqtt.connect(profile.url,{username:profile.source,password:profile.password,
      ca:profile.ca||undefined,rejectUnauthorized:true,reconnectPeriod:3000,clean:true,
      resubscribe:false,queueQoSZero:false});
    client.on("connect",()=>{
      for(const topic of listeners.keys())client.subscribe(topic,{qos:1});
      update(true);
    });
    client.on("offline",()=>update(false));
    client.on("error",()=>update(false));
    client.on("message",(topic,payload,packet)=>{
      for(const fn of listeners.get(topic)?.values()||[])fn(topic,payload,packet);
    });
  }
  return {
    get connected(){return !!client?.connected;},
    register(node){nodes.add(node);if(!client)start();update(client.connected);},
    deregister(node,done){
      nodes.delete(node);
      if(nodes.size)return done();
      const last=client;client=null;last.end(true,done);
    },
    subscribe(topic,options,fn,id){
      if(!listeners.has(topic)){
        listeners.set(topic,new Map());
        if(client.connected)client.subscribe(topic,options);
      }
      listeners.get(topic).set(id,fn);
    },
    unsubscribe(topic,id){
      const group=listeners.get(topic);
      if(!group)return;
      group.delete(id);
      if(!group.size){listeners.delete(topic);if(client?.connected)client.unsubscribe(topic);}
    },
    publish({topic,payload,qos,retain},done){client.publish(topic,payload,{qos,retain},done);}
  };
}

module.exports = function(RED) {
  const profile=RED.settings?.flowUns;
  let auto;
  if(profile && RED.httpAdmin && RED.auth?.needsPermission){
    RED.httpAdmin.get("/flow-uns/paths",RED.auth.needsPermission("flows.read"),(req,res)=>{
      res.json({team:profile.team,source:profile.source,paths:profile.paths});
    });
  }
  function attach(node, config, channel) {
    RED.nodes.createNode(node, config);
    const incoming=channel==="uns";
    const automatic=(incoming||(channel==="telemetry"&&config.unsOutput))&&!config.broker&&profile;
    if(automatic){
      const granted=profile.paths.find(x=>incoming?
        x.uid===config.uid && x.property===config.property : x.tag && x.tag===config.tag);
      if(!granted || (config.source && config.source!==profile.source && !incoming)){
        node.error("이 장치에 승인된 UNS 경로가 없습니다.");return;
      }
      if(incoming)config.topic=granted.topic;
      config.source=profile.source;
    }
    if(incoming && (!/^uns\/v1\/[^+#/\0]+\/[^+#/\0]+(?:\/[^+#/\0]+)+$/u.test(config.topic||"") || !config.uid || !config.property)){
      node.error("플랫폼에서 UNS 속성을 선택하세요.");return;
    }
    const broker=automatic?(auto??=managedBroker(profile)):RED.nodes.getNode(config.broker);
    if (!broker || !incoming && !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(config.source)) {
      node.error("MQTT 연결과 데이터 소스 UUID를 확인하세요.");
      return;
    }
    const topic = incoming?config.topic:"flow/v1/" + config.source + "/" + channel;
    node.brokerConn = broker;
    broker.register(node);
    node.on("close", (removed, done) => {
      if (incoming || channel === "properties" || channel === "requests") broker.unsubscribe(topic, node.id, removed);
      Promise.resolve(node.shutdownEdge?.()).then(()=>broker.deregister(node, done, removed),done);
    });
    return {broker, topic};
  }
  const valid = v => typeof v === "boolean" || Number.isFinite(v) ||
    (typeof v === "string" && v.length <= 512);
  const quality = new Set(["GOOD","BAD","UNCERTAIN"]);
  RED.nodes.registerType("flow plc tags",function(config){
    RED.nodes.createNode(this,config);
    this.on("input",(msg,send,done)=>{
      const data=msg.payload;
      if(!data||typeof data!=="object"||Array.isArray(data)||Buffer.isBuffer(data))
        return done(Error("태그명과 값의 객체가 필요합니다."));
      const points=Object.entries(data).map(([tag,value])=>({tag:(config.prefix||"")+tag,value,quality:msg.quality??"GOOD"}));
      if(!points.length||points.length>500||points.some(p=>!valid(p.value)||!quality.has(p.quality)))
        return done(Error("태그 수, 품질, 값 형식을 확인하세요."));
      msg.payload=points;
      send(msg);
      done();
    });
  });

  const uuid=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const handlers=new Set();
  RED.nodes.registerType("flow service in",function(config){
    const key=JSON.stringify([config.broker,config.source,config.asset,config.service]);
    if(!config.asset||!config.service||handlers.has(key)){
      RED.nodes.createNode(this,config);
      this.error("설비와 서비스 이름을 지정하고 중복 등록을 확인하세요.");
      return;
    }
    const link=attach(this,config,"requests");
    if(!link)return;
    handlers.add(key);
    const seen=new Map();
    this.on("close",()=>handlers.delete(key));
    link.broker.subscribe(link.topic,{qos:1},(topic,payload,packet)=>{
      if(topic!==link.topic||packet?.retain||payload.length>4096)return;
      try{
        const p=JSON.parse(payload.toString());
        const now=Date.now();
        if(p.asset!==config.asset||p.service!==config.service||!uuid.test(p.id)||
          !Number.isSafeInteger(p.expires)||p.expires<=now||p.expires>now+30000||
          !Number.isFinite(p.argument)||seen.has(p.id))return;
        for(const [id,expires] of seen)if(expires<=now)seen.delete(id);
        if(seen.size>=4096)throw Error("서비스 요청 한도 초과");
        seen.set(p.id,p.expires);
        this.send({payload:p.argument,flowRequest:{id:p.id,expires:p.expires,source:config.source,asset:p.asset,service:p.service}});
      }catch(e){this.error(e);}
    },this.id);
  });
  RED.nodes.registerType("flow service reply",function(config){
    const link=attach(this,config,"replies");
    if(!link)return;
    this.on("input",(msg,send,done)=>{
      const p=msg.flowRequest;
      if(!p||p.source!==config.source||!uuid.test(p.id)||!Number.isSafeInteger(p.expires)||
         p.expires<=Date.now()||!valid(msg.payload)||link.broker.connected===false)
        return done(Error("응답 대상, 기한, MQTT 연결 및 결과를 확인하세요."));
      const payload=JSON.stringify({id:p.id,ok:msg.ok!==false,value:msg.payload});
      link.broker.publish({topic:link.topic,payload,qos:1,retain:false},done);
    });
  });
  function tagOutput(config,uns) {
    config.unsOutput=uns;
    const link = attach(this,config,"telemetry");
    if (!link) return;
    const warn=text=>this.warn(text);
    const clock=edge.clock(process.env.FLOW_EDGE_CLOCK_ORIGIN,warn);
    const queue=(config.buffered||config.confirmStorage)?edge.spool(RED.settings.userDir,JSON.stringify([this.id,config.broker,link.topic]),link,warn,config.confirmStorage?this.id:undefined):null;
    this.shutdownEdge=()=>{clock.close();return queue?.close();};
    this.on("input",async(msg,send,done)=>{

      try {
        if(uns && (!/^UNS\.[a-f0-9-]{36}$/.test(config.tag)||Array.isArray(msg.payload)))
          throw Error("UNS 출력은 플랫폼에서 발급한 태그와 단일 측정값이 필요합니다.");
        if (msg.flowProperty) throw Error("수신한 속성의 자동 재전송을 차단했습니다.");
        const points = Array.isArray(msg.payload) ? msg.payload : [{
          tag: config.tag || msg.tag, value: msg.payload, quality: msg.quality ?? "GOOD"
        }];
        await clock.ready;
        const timestamp = msg.timestamp ?? clock.now();
        if (!Number.isSafeInteger(timestamp) || timestamp < 1 || timestamp > clock.now()+60000 ||
            points.length < 1 || points.length > 500) throw Error("측정 시각 또는 태그 개수를 확인하세요.");
        const names = new Set();
        const payload = JSON.stringify({timestamp,points:points.map(p=>{
          if (!p || typeof p.tag!=="string" || !/^[\p{L}\p{N}_.: -]{1,128}$/u.test(p.tag) ||
              p.tag.trim()!==p.tag || names.has(p.tag) || !valid(p.value) || !quality.has(p.quality ?? "GOOD"))
            throw Error("태그 이름, 값, 품질 또는 중복을 확인하세요.");
          names.add(p.tag);
          return {tag:p.tag,value:p.value,quality:p.quality ?? "GOOD"};
        })});
        if (Buffer.byteLength(payload)>262144) throw Error("배치가 256 KiB를 초과했습니다.");
        if(queue){await queue.put(payload);done();return;}
        if(link.broker.connected===false)throw Error("MQTT 연결 끊김 · 디스크 대기열이 꺼져 있습니다.");
        link.broker.publish({topic:link.topic,payload,qos:1,retain:false},done);
      } catch(e) { done(e); }
    });
  }
  RED.nodes.registerType("flow tag out",function(config){tagOutput.call(this,config,false);});
  RED.nodes.registerType("flow uns out",function(config){tagOutput.call(this,config,true);});
  function propertyInput(config,uns){
    const link = attach(this,config,uns?"uns":"properties");
    if (!link) return;
    const last = new Map();
    link.broker.subscribe(link.topic,{qos:1},(topic,payload,packet)=>{
      if (packet?.retain || topic!==link.topic) return;
      try {
        const p=JSON.parse(payload.toString());
        if(uns && (topic!==link.topic || packet?.retain || p.uid!==config.uid || p.property!==config.property))return;
        if ((config.asset && p.asset!==config.asset) || (config.property && p.property!==config.property)) return;
        if (typeof p.asset!=="string" || typeof p.property!=="string" ||
            !Number.isSafeInteger(p.timestamp) || !Number.isSafeInteger(p.expires) ||
            !["GOOD","UNCERTAIN","BAD","STALE","TYPE_ERROR","CALC_ERROR"].includes(p.state) ||
            !(valid(p.value) || (["TYPE_ERROR","CALC_ERROR"].includes(p.state) && p.value===null))) throw Error("잘못된 속성 메시지");
        const key=JSON.stringify([p.asset,p.property]);
        const old=last.get(key);
        const times=p.times ?? [p.timestamp];
        if (!Array.isArray(times) || !times.length || times.length>64 || !times.every(Number.isSafeInteger) ||
            Math.max(...times)!==p.timestamp) throw Error("잘못된 입력 시각");
        if (old && (old.timestamp>p.timestamp || (old.timestamp===p.timestamp &&
            (old.times.length!==times.length || !times.some((v,i)=>v>old.times[i]) ||
             times.some((v,i)=>v<old.times[i]))))) return;
        last.delete(key);
        if (last.size>=10000) last.delete(last.keys().next().value);
        last.set(key,{timestamp:p.timestamp,times});
        if (p.expires<Date.now() && quality.has(p.state) && p.state!=="BAD") p.state="STALE";
        const msg={topic,flowProperty:p,payload:p.value,quality:p.state,timestamp:p.timestamp};
        this.send(p.state==="GOOD"?[msg,null]:[null,msg]);
      } catch(e) { this.error(e); }
    },this.id);
  }
  RED.nodes.registerType("flow property in",function(config){propertyInput.call(this,config,false);});
  RED.nodes.registerType("flow uns in",function(config){propertyInput.call(this,config,true);});
};
