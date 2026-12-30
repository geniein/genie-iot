import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync} from "node:crypto";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

test("M147 supervisor stops after three short-lived restart attempts",{skip:process.platform==="win32"},t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"flow-restarts-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,"worker");
  fs.writeFileSync(file,'#!/bin/sh\necho attempt >> "$UPDATE_HOME/count"\nexit 1\n',{mode:0o700});
  fs.writeFileSync(root+"/key",generateKeyPairSync("ed25519").publicKey.export({format:"pem",type:"spki"}));
  const result=spawnSync("agent/target/debug/flow-agent",["--supervise"],{
    timeout:20000,env:{PATH:process.env.PATH,AGENT_BINARY:file,UPDATE_SOURCE:root,UPDATE_HOME:root,UPDATE_PUBLIC_KEY:root+"/key"}
  });
  assert.equal(result.status,1,result.stderr.toString());
  assert.equal(fs.readFileSync(root+"/count","utf8").trim().split("\n").length,4);
});
