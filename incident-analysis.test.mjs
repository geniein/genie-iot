import test from "node:test";
import assert from "node:assert/strict";
import { analyze } from "./incident-analysis.mjs";
test("M75 장애 구간, 확인, 해제, 배포 및 Agent 이벤트 시간순 연결", () => {
  const e = {opened:900000, acknowledged:920000, actor:"담당자", resolved:950000, kind:"http",message:"HTTP 503"};
  const d = {incidents:[e],versions:[{time:299999,finished:300000,outcome:"success"}],agentEvents:[{time:1550001,kind:"exit"},{time:905000,kind:"watchdog"}]};
  const result=analyze(d,e);
  assert.equal(result.seconds,50);
  assert.deepEqual(result.rows.map(r=>r.time),[300000,900000,905000,920000,950000]);
  assert.match(result.rows[2].label,/무응답/);
  assert.match(result.rows[3].label,/담당자/);
  assert.match(result.advice,/응답 코드/);
  assert.equal(analyze(d,{...e,resolved:null},970000).seconds,70);
});
