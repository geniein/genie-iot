import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";

export function verifyContents(archive,inventory){
  const {digests,packages}=JSON.parse(execFileSync("python3",["delivery/archive-evidence.py",archive],{maxBuffer:8000000}));
  for(const [file,hash] of Object.entries(digests))
    assert.equal(hash,inventory.artifacts[file],file);
  const expected=Object.fromEntries(inventory.npm.filter(p=>!p.dev).map(p=>[p.path,[p.name,p.version]]));
  assert.deepEqual(packages,expected);
  return packages;
}

export function impact(scan,inventory,packages){
  const findings=[];
  for(const r of scan.results){
    for(const v of r.Vulnerabilities??[]){
      if(["MEDIUM","LOW"].includes(v.Severity)) continue;
      const locations=[];
      if(r.Type==="npm"){
        const runtime=r.Target==="runtime/package-lock.json";
        for(const [folder,[name,version]] of Object.entries(packages)){
          if(runtime===folder.startsWith("agent/runtime/") && name===v.PkgName && version===v.InstalledVersion)
            locations.push(folder);
        }
      }else if(r.Type==="jar"){
        const path=v.PkgPath?.split(".jar/")[1];
        if(path&&inventory.java.includes(path))locations.push(path);
      }else if(r.Type==="cargo"){
        if(inventory.rust.some(p=>p.name===v.PkgName && p.version===v.InstalledVersion))
          locations.push("Cargo host dependency");
      }
      findings.push({target:r.Target,id:v.VulnerabilityID,name:v.PkgName,version:v.InstalledVersion,severity:v.Severity,locations});
    }
  }
  return findings;
}

// A clean scan with no components is not evidence of coverage.
export function coverage(scan,inventory,packages){
  const groups=["agent/Cargo.lock","package-lock.json","runtime/package-lock.json","Java"];
  const expected=[inventory.rust,[],[],inventory.java];
  for(const [folder,[name,version]] of Object.entries(packages))
    expected[folder.startsWith("agent/runtime/")?2:1].push({name,version});
  assert.equal(scan.results.length,groups.length);
  return groups.map((target,index)=>{
    const result=scan.results.find(r=>r.Target===target);
    assert.ok(result?.Packages?.length && Array.isArray(result.Packages),target);
    const ids=new Set(result.Packages.map(p=>index===3?
      p.FilePath?.split(".jar/")[1]:JSON.stringify([p.Name,p.Version])));
    for(const p of expected[index])
      assert.ok(ids.has(index===3?p:JSON.stringify([p.name,p.version])),target);
    return {target,covered:expected[index].length};
  });
}
