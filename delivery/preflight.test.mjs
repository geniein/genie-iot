import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import net from "node:net";
import {once} from "node:events";
test("existing destination and busy platform port block installation",async t=>{
  const s=net.createServer();
  t.after(()=>s.close());
  s.listen(3100,"127.0.0.1");
  await once(s,"listening").catch(err=>{if(err.code!=="EADDRINUSE")throw err;});
  const r=spawnSync(process.execPath,["delivery/preflight.mjs",".","basic"]);
  assert.equal(r.status,1);
  const failed=JSON.parse(r.stdout).results.filter(c=>!c.ok).map(c=>c.name);
  assert.ok(failed.includes("127.0.0.1:3100")&&failed.includes("New external directory"));
});
test("missing release evidence fails closed",()=>{
  const r=spawnSync(process.execPath,["delivery/gate.mjs"]);
  assert.equal(r.status,1);
  assert.equal(JSON.parse(r.stdout).status,"HOLD");
});
