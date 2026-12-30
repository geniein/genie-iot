import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import {spawnSync} from "node:child_process";

const [dir,mode="industrial"]=process.argv.slice(2);
if(!dir||!["basic","industrial"].includes(mode))throw Error("NEW_HOME [basic|industrial]");
const home=path.resolve(dir);
const results=[];
function check(name,ok){results.push({name,ok:Boolean(ok)});}
function command(name,...args){
  const r=spawnSync(name,args,{encoding:"utf8",timeout:10000,env:{...process.env,LANG:"C"}});
  return r.status===0?r.stdout+r.stderr:"";
}
check("OS",["linux","darwin"].includes(process.platform));
check("Node.js 24+",Number(process.versions.node.split(".")[0])>=24);
check("OpenSSL",command("openssl","version"));
check("Docker",command("docker","info","--format","{{.ServerVersion}}"));
check("Compose",command("docker","compose","version"));
const industrial=mode==="industrial";
if(industrial)check("JDK 21+",Number(command("java","-version").match(/version "(\d+)/)?.[1])>=21);
for(const image of ["postgres:17-alpine",...(industrial?["eclipse-mosquitto:2"]:[])])
  check(image,command("docker","image","inspect","--format","{{.Id}}",image));
let freeBytes;
try{
  const parent=fs.realpathSync(path.dirname(home));
  fs.accessSync(parent,fs.constants.W_OK|fs.constants.X_OK);
  const resolved=path.join(parent,path.basename(home));
  const stat=fs.statfsSync(parent);
  freeBytes=stat.bavail*stat.bsize;
  check("New external directory",!fs.lstatSync(home,{throwIfNoEntry:false}) &&
    resolved!==process.cwd()&&!resolved.startsWith(process.cwd()+path.sep));
}catch{check("Writable parent",false);}
for(const port of [3100,3200,3300,8883,9443,55432,...(industrial?[3500,3600]:[])]){
  const available=await new Promise(resolve=>{
    const server=net.createServer(c=>c.destroy());
    server.once("error",()=>resolve(false));
    server.listen(port,"127.0.0.1",()=>server.close(()=>resolve(true)));
  });
  check("127.0.0.1:"+port,available);
}
const pass=results.every(r=>r.ok);
console.log(JSON.stringify({mode,freeBytes,pass,results},null,2));
if(!pass)process.exitCode=1;
