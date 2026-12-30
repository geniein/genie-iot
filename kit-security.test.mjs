import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { requirePrivate, stageDependencies } from "./kit-security.mjs";

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"flow-package-")));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  return root;
}

test("private files reject shared permissions, symbolic links and hard links", t => {
  const dir = fixture(t);
  const file = path.join(dir,"key");
  fs.writeFileSync(file,"fixture",{mode:0o600});
  requirePrivate(file);
  fs.chmodSync(file,0o640);
  assert.throws(()=>requirePrivate(file),/전용 권한/);
  fs.chmodSync(file,0o600);
  fs.symlinkSync(file,file+".link");
  assert.throws(()=>requirePrivate(file+".link"),/전용 권한/);
  fs.linkSync(file,file+".hard");
  assert.throws(()=>requirePrivate(file),/전용 권한/);
});

test("only locked runtime packages and nested runtime dependencies ship", t => {
  const root = fixture(t);
  const out = path.join(root,"out");
  const key = "node_modules/@scope/example";
  const packages = {};
  for(const name of [key,key+"/node_modules/runtime",key+"/node_modules/dev",key+"/node_modules/extra"]){
    const dir = path.join(root,name);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,"package.json"),JSON.stringify({name,version:"1.0.0"}));
    if(!name.endsWith("/extra")) packages[name]={version:"1.0.0",dev:name.endsWith("/dev")};
  }
  const lock=()=>fs.writeFileSync(path.join(root,"package-lock.json"),JSON.stringify({packages}));
  lock();
  stageDependencies(root,out);
  assert.deepEqual(fs.readdirSync(path.join(out,key,"node_modules")),["runtime"]);
  packages[key].version="2.0.0";
  lock();
  assert.throws(()=>stageDependencies(root,out),/버전 불일치/);
  packages[key].version="1.0.0";
  lock();
  fs.symlinkSync(root,path.join(root,key,"escape"));
  assert.throws(()=>stageDependencies(root,path.join(root,"out2")),/링크 오류/);
});

test("package paths cannot leave node_modules", t => {
  const root=fixture(t);
  for(const key of ["../outside","node_modules/../outside","node_modules/a/../../outside","/tmp/other"]){
    fs.writeFileSync(path.join(root,"package-lock.json"),JSON.stringify({packages:{[key]:{version:"1"}}}));
    assert.throws(()=>stageDependencies(root,path.join(root,"out")),/패키지 경로/);
  }
});
