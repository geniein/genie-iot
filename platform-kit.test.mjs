import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import net from "node:net";
test(
  "M80 새 설치, 실행, 격리 복원, 업그레이드 및 롤백",
  { timeout: 240000 },
  async (t) => {
    const industrial=process.env.FLOW_KIT_INDUSTRIAL==="1";
    for (const port of [...(industrial?[3500,3600]:[]),3100, 3200, 3300, 8883, 9443, 55432]) {
      const s = net.createServer().listen(port, "127.0.0.1");
      await once(s, "listening");
      await new Promise((resolve) => s.close(resolve));
    }
    const dir = fs.mkdtempSync(path.join(industrial?os.homedir():os.tmpdir(), ".flow-kit-test-")),
      home = path.join(dir, "platform");
    const state = () =>
      JSON.parse(fs.readFileSync(path.join(home, "active.json")));
    const args = (action, ...extra) => [
      "platform-kit.mjs",
      action,
      home,
      ...extra,
    ];
    const kit = (...a) =>
      execFileSync(process.execPath, args(...a), {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
      });
    let child;
    async function stop() {
      if (child && child.exitCode === null && !child.signalCode) {
        child.kill("SIGTERM");
        await once(child, "exit");
      }
    }
    t.after(async () => {
      await stop();
      if (fs.existsSync(path.join(home, "compose.yaml")))
        execFileSync("docker", ["compose", "down", "-v"], {
          cwd: home,
          env: { PATH: process.env.PATH, HOME: process.env.HOME },
          stdio: "inherit",
        });
      if(industrial&&fs.existsSync(path.join(home,".env"))){
        const name=fs.readFileSync(path.join(home,".env"),"utf8").match(/^COMPOSE_PROJECT_NAME=(fp_[0-9a-f]{16})$/m)?.[1];
        if(name)for(const args of [["rm","-f",name+"-industrial"],["volume","rm",name+"-industrial-data"]])
          try{execFileSync("docker",args,{stdio:"ignore"});}catch{}
      }
      fs.rmSync(dir, { recursive: true, force: true });
    });
    async function start() {
      child = spawn(process.execPath, args("start"), { stdio: "inherit" });
      for (let i = 0; i < 150; i++) {
        assert.equal(child.exitCode, null);
        const r = await fetch("http://127.0.0.1:3100/ready", {
          signal: AbortSignal.timeout(500),
        }).catch(() => null);
        if(r?.ok){
          const status=await r.json();
          if(industrial){
            assert.equal(status.engine,"online");
            assert.equal(status.mqtt,"online");
          }
          if(status.ready)return;
        }
        await wait(250);
      }
      assert.fail("관리 서버 기동 시간 초과");
    }
    kit("install");
    const original = state().current;
    kit("check");
    const release = path.join(home,"releases",original.id);
    const packages = JSON.parse(fs.readFileSync(path.join(release,"platform-dependencies.json")));
    assert.ok(packages.some(p=>p.name==="pg"));
    for(const item of ["node_modules/playwright-core","node_modules/s3rver","chrome-demo.mjs","tls-fixture.mjs"])
      assert.equal(fs.existsSync(path.join(release,item)),false);
    const rejected = pattern => assert.throws(
      ()=>execFileSync(process.execPath,args("check"),{stdio:"pipe"}),
      error=>pattern.test(error.stderr.toString()));
    for(const name of [".env",".secrets/archive.key","active.json"]){
      const target=path.join(home,name);
      fs.chmodSync(target,0o644);
      try { rejected(/전용 권한/); } finally { fs.chmodSync(target,0o600); }
    }
    const compose=path.join(home,"compose.yaml");
    const saved=fs.readFileSync(compose);
    fs.appendFileSync(compose,"\n# fixture");
    try { rejected(/Compose 구성이 변경/); } finally { fs.writeFileSync(compose,saved); }
    fs.writeFileSync(
      path.join(home, ".state/profiles/preserved.txt"),
      "fixture",
    );
    await start();
    if(industrial){
      const token=fs.readFileSync(path.join(home,".secrets/industrial/service.key"),"utf8").trim();
      const res=await fetch("http://127.0.0.1:3500/internal/v1/models",{
        method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
        body:JSON.stringify({team:"kit-test",action:"source",actor:"kit",revision:0,name:"fixture",staleMs:10000})
      });
      assert.equal(res.status,200);
      const {sources}=await res.json();
      kit("source",sources[0].id);
      assert.ok(fs.existsSync(path.join(home,".secrets/industrial",sources[0].id+".key")));
    }
    await stop();
    kit("upgrade");
    assert.notEqual(state().current.id, original.id);
    assert.equal(
      fs.readFileSync(
        path.join(
          home,
          "releases",
          state().current.id,
          "agent/profiles/preserved.txt",
        ),
        "utf8",
      ),
      "fixture",
    );
    const backup = state().backup;
    assert.ok(fs.statSync(backup).size > 0);
    await start();
    await stop();
    const output=kit("restore", backup);
    assert.match(output,/격리 복원 완료/);
    if(industrial){
      const db=output.match(/격리 복원 완료 (flow_recovery_[a-f0-9]+)/)[1];
      const count=execFileSync("docker",["compose","exec","-T","db","psql","-U","flow","-d",db,"-Atc",
        "SELECT count(*) FROM flow_industrial.models WHERE team='kit-test' AND revision=1"],{
        cwd:home,env:{PATH:process.env.PATH,HOME:process.env.HOME},encoding:"utf8"});
      assert.equal(count.trim(),"1");
    }
    const restored = fs
      .readdirSync(home)
      .find((n) => n.startsWith("recovered-"));
    assert.equal(
      fs.readFileSync(
        path.join(home, restored, "agent/profiles/preserved.txt"),
        "utf8",
      ),
      "fixture",
    );
    kit("rollback");
    assert.deepEqual(state().current, original);
    await start();
    await stop();
    kit("stop-db");
    fs.appendFileSync(
      path.join(home, "releases", original.id, "server.mjs"),
      "\n// modified",
    );
    assert.throws(
      () => execFileSync(process.execPath, args("check"), { stdio: "pipe" }),
      /파일이 변경/,
    );
  },
);
