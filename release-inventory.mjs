// Offline build inventory. No service connection or credential files.
import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {industrialFiles,jar} from "./kit-industrial.mjs";

const run=(cmd,...args)=>execFileSync(cmd,args,{encoding:"utf8",maxBuffer:32*1024*1024});
const read=p=>JSON.parse(fs.readFileSync(p,"utf8"));
const hash=p=>createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const files=["platform-kit.mjs","kit-security.mjs","kit-industrial.mjs","compose.yaml","package-lock.json","agent/runtime/package-lock.json","agent/Cargo.lock",
  "agent/target/release/flow-agent","public/bundle.js","public/bundle.css","public/OFL.txt",...industrialFiles];
const artifacts=Object.fromEntries(files.map(f=>[f,hash(f)]));
const npm=[];
for(const dir of [".","agent/runtime"]){
  const {packages}=read(path.join(dir,"package-lock.json"));
  for(const [key,entry] of Object.entries(packages)){
    if(!key)continue;
    const folder=path.join(dir,key);
    const manifest=path.join(folder,"package.json");
    if(!fs.existsSync(manifest)){
      if(entry.optional||entry.dev)continue;
      throw Error("Missing installed dependency "+folder);
    }
    const pkg=read(manifest);
    if(pkg.version!==entry.version)throw Error("Dependency version mismatch "+folder);
    const notices=fs.readdirSync(folder).filter(n=>/^(license|licence|notice|copying)([.-]|$)/i.test(n));
    if(!notices.length&&!pkg.license)notices.push(...fs.readdirSync(folder).filter(n=>/^readme/i.test(n)));
    npm.push({path:folder,name:pkg.name,version:pkg.version,dev:!!entry.dev,license:pkg.license||entry.license||null,notices});
  }
}
const target=run("rustc","-vV").match(/^host: (.+)$/m)[1];
const crates=JSON.parse(run("cargo","metadata","--locked","--offline","--format-version","1",
  "--manifest-path","agent/Cargo.toml","--filter-platform",target)).packages
  .filter(p=>p.source);
const rust=crates.map(({name,version,license})=>({name,version,license}));
const java=run("jar","tf",jar).split("\n").filter(x=>x.startsWith("BOOT-INF/lib/")&&x.endsWith(".jar")).sort();
const review = npm.filter(p=>!p.dev && !p.license).map(p=>({
  name:p.name, version:p.version, path:p.path,
  evidence:p.notices.map(name=>{
    const file=path.join(p.path,name);
    if(!fs.lstatSync(file).isFile())throw Error("Invalid notice "+file);
    return {file,sha256:hash(file)};
  }),
}));
const report={target,artifacts,npm,rust,java,review};
fs.writeFileSync("release-inventory.json",JSON.stringify(report,null,2)+"\n");
console.log("Installed npm",npm.length,"Missing license field",npm.filter(p=>!p.license).length,
            "Cargo host dependencies",rust.length,"JAR libraries",java.length);
const notices=["Flow Platform — third-party notices (draft)",
  "Rust and Java dependencies are listed separately in release-inventory.json.",
  "Entries without notice files require manual review."];
for(const p of npm.filter(p=>!p.dev)){
  notices.push("\n--- "+p.path+" "+p.version+" ("+(p.license||"review required")+") ---");
  if(!p.notices.length) notices.push("Manual review required");
  for(const name of p.notices){
    const file=path.join(p.path,name);
    if(!fs.lstatSync(file).isFile()) throw Error("Invalid notice "+file);
    notices.push(name,fs.readFileSync(file,"utf8"));
  }
}
for(const crate of crates){
  const folder=path.dirname(crate.manifest_path);
  notices.push("\n--- "+crate.name+" "+crate.version+" ("+(crate.license||"review required")+") ---");
  const names=fs.readdirSync(folder).filter(n=>/^(license|licence|notice|copying)([.-]|$)/i.test(n)
    && fs.lstatSync(path.join(folder,n)).isFile());
  if(!names.length) notices.push("Manual review required");
  for(const name of names) notices.push(name,fs.readFileSync(path.join(folder,name),"utf8"));
}
notices.push(run("python3","delivery/java-notices.py",jar));
fs.writeFileSync("THIRD-PARTY.txt",notices.join("\n")+"\n");
