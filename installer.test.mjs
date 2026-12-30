import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { spawn, execFileSync } from "node:child_process";
import { signFile } from "./agent/installer/signature.mjs";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { chromium } from "playwright-core";
import { initializePKI, rollover } from "./identity.mjs";
import { registration, setup } from "./agent/installer/setup.mjs";
import { installers, manifest } from "./agent/installer/catalog.mjs";
import { testAdmin } from "./test-admin.mjs";
import { connect } from "./storage.mjs";
import { hash } from "./fleet.mjs";

test("M26 CA별 목록, 관리자 권한, Chrome 다운로드와 체크섬 확인", async (t) => {
  const payload = process.env.FLOW_TEST_MAC_PAYLOAD;
  const dir = fs.mkdtempSync(".state-test-m26-");
  const env = {
    ...process.env,
    PORT: "43626",
    STATE: dir,
    FLOW_INSTALLER_DIR: dir,
    FLOW_PKI_DIR: dir + "/ca",
    MQTT_BIND: "127.0.0.1",
    MQTT_TLS_PORT: "46126",
    EDITOR_TLS_PORT: payload ? "9443" : "46226",
  };
  const host = "127.0.0.1";
  initializePKI(env.FLOW_PKI_DIR, host);
  const ca = new X509Certificate(fs.readFileSync(dir + "/ca/ca.pem"));
  const offline = payload && env.FLOW_OFFLINE === "1";
  const name = offline ? "FlowAgent-darwin-arm64-offline.pkg" : "FlowAgent-darwin-arm64.pkg";
  const file = path.join(dir, name);
  if (payload) {
    execFileSync(process.execPath, ["agent/installer/build.mjs"], {env, stdio:"inherit"});
  }
  else fs.writeFileSync(file, "fixture");
  if (!payload) await manifest(file, ca);
  const signed = process.env.FLOW_TEST_SIGN === "1";
  if (signed) {
    const pair = generateKeyPairSync("rsa", {modulusLength:3072});
    env.FLOW_SIGN_PUBLIC = dir + "/trusted.pem";
    fs.writeFileSync(env.FLOW_SIGN_PUBLIC, pair.publicKey.export({type:"spki",format:"pem"}));
    signFile(file, pair.privateKey.export({type:"pkcs8",format:"pem"}));
  }
  initializePKI(dir + "/other", host);
  assert.equal(installers(dir + "/other", dir).length, 0);
  const server = spawn(process.execPath, ["server.mjs"], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  let b, agent;
  t.after(async () => {
    await b?.close();
    if (agent && agent.exitCode === null && !agent.signalCode) {
      agent.kill();
      await once(agent, "exit");
    }
    if (server.exitCode === null && !server.signalCode) {
      server.kill();
      await once(server, "exit");
    }
    const sql = await connect();
    try {
      await sql.query(
        "DROP SCHEMA IF EXISTS flow_" +
          hash(path.resolve(dir)).slice(0, 20) +
          " CASCADE",
      );
    } finally {
      await sql.end();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  const key = await testAdmin(server, env);
  const base = "http://" + host + ":" + env.PORT + "/";
  const req = (auth, body) =>
    fetch(base + "installers", {
      method: "POST",
      headers: { Authorization: "Bearer " + auth },
      body: JSON.stringify(body),
    });
  assert.equal((await req("invalid", { action: "list" })).status, 401);
  assert.equal(
    (await req(key, { action: "download", name: "../ca/ca.key" })).status,
    404,
  );
  b = await chromium.launch({ channel: "chrome" });
  const page = await b.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(base + "#" + key);
  await page.locator("nav").getByText("인프라 운영").click();
  await page.getByText("현장 장치 관리", { exact: true }).click();
  await page.getByText("Device Agent 설치 파일", { exact: true }).click();
  if (offline) await page.getByLabel("설치 방식").selectOption("offline");
  const button = page.getByRole("button", { name: /macOS arm64/ });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    button.click(),
  ]);
  assert.equal(download.suggestedFilename(), name);
  if (signed) {
    const [sig] = await Promise.all([page.waitForEvent("download"),page.getByRole("button",{name:"서명 파일 (.sig)"}).click()]);
    assert.deepEqual(fs.readFileSync(await sig.path()),fs.readFileSync(file+".sig"));
  }
  assert.deepEqual(
    fs.readFileSync(await download.path()),
    fs.readFileSync(file),
  );
  if (payload) await page.locator('select[name="initialRuntime"]').selectOption("agent");
  await page.getByPlaceholder("예) 압축기 A").fill("Edge M42");
  await page.getByRole("button", { name: "등록 코드 발급" }).click();
  await page.getByText("설치 키 발급 완료").waitFor();
  assert.equal(await page.locator(".setup-key code").count(), 0);
  await page.getByText("값 보기", { exact: true }).click();
  const fields = await page.locator(".setup-key code").allTextContents();
  assert.deepEqual(registration("", fields[0]), { host, code: fields[1] });
  assert.throws(() => registration("other.local", fields[0]));
  assert.throws(() => registration("", "FP1:bad/host:" + fields[1]));
  await page.getByText("값 가리기").click();
  await page.screenshot({
    path: "recordings/agent-enrollment.png",
    fullPage: true,
  });
  await page.getByText("코드 숨기기", { exact: true }).click();
  assert.equal(await page.locator(".setup-key").count(), 0);
  const root = path.resolve(dir, "onboard");
  fs.mkdirSync(root);
  fs.copyFileSync(dir + "/ca/ca.pem", root + "/ca.pem");
  if (payload) {
    execFileSync("pkgutil", [
      "--expand",
      await download.path(),
      path.resolve(dir, "pkg"),
    ]);
    execFileSync("tar", [
      "-xzf",
      path.resolve(dir, "pkg/Scripts/payload.tar.gz"),
      "-C",
      root,
    ]);
    fs.copyFileSync(dir + "/ca/ca.pem", root + "/ca.pem");
    assert.equal(fs.existsSync(root+"/bin/node"),false);
    assert.equal(fs.existsSync(root+"/agent/runtime"),false);
    execFileSync(root + "/agent/target/release/flow-agent", ["--enroll"], {
      env: { PATH: root, EDITOR_TLS_PORT: env.EDITOR_TLS_PORT },
      cwd: root,
      input: "\n" + fields[0] + "\n",
    });
  } else await setup(root, "", fields[0], Number(env.EDITOR_TLS_PORT));
  await page.getByText(/2 \/ 4 · 인증서 발급 완료/).waitFor();
  const folder = root + "/config/";
  agent = spawn(
    payload
      ? root + "/agent/target/release/flow-agent"
      : "agent/target/debug/flow-agent",
    payload ? ["--service"] : [],
    {
      cwd: payload ? root : process.cwd(),
      stdio: "inherit",
      env: {
        ...env,
        STATE: path.resolve(dir),
        PATH: payload ? root : env.PATH,
        MQTT_HOST: host,
        MQTT_CA: folder + "ca.pem",
        DEVICE_TOKEN_FILE: folder + "device.token",
        DEVICE_KEY: folder + "device.key",
        DEVICE_CERT: folder + "device.pem",
        FLOW_LOCAL_PORT: "41943", RED_PORT: "41942",
      },
    },
  );
  await page.getByText(/3 \/ 4 · 연결됨/).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "장치 정보 확인" }).click();
  await page.getByRole("button", { name: "장치 승인", exact: true }).click();
  await page.locator(".action-dialog [data-confirm]").click();
  await page
    .getByText(/4 \/ 4 · 승인 및 설정 적용 완료/)
    .waitFor({ timeout: 25000 });
  if (payload) {
    const digest=fs.readFileSync(root+"/runtime.sha256","utf8").trim();
    if (offline) {
      assert.ok(fs.existsSync(root+"/inbox/"+digest+".fpruntime"));
      fs.unlinkSync(dir+"/"+digest+".fpruntime");
    }
    const api=async (route,body={})=>{
      const r=await fetch(base+route,{method:"POST",headers:{Authorization:"Bearer "+key},body:JSON.stringify(body)});
      assert.equal(r.status,200);return r.json();
    };
    const [device]=await api("devices");
    assert.equal(device.status,"중지됨");
    assert.ok(!fs.existsSync(path.join(dir,"engines")));
    await api("command",{id:device.id,action:"start"});
    for(let i=0;i<60;i++){
      const [d]=await api("devices");
      if(d.status==="실행 중") break;
      if(d.failure)throw Error(d.failure);
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    assert.ok(fs.existsSync(path.join(dir,"engines",digest,"bin/node")));
    const status=await (await fetch("http://127.0.0.1:41943/status")).json();
    assert.equal(status.connected,true); assert.equal(status.port,41942);
    assert.equal(status.redVersion,"4.1.20");
  }
  // Keep the file size unchanged so the client must verify the digest.
  const modified = fs.readFileSync(file);
  modified[0] ^= 1;
  fs.writeFileSync(file, modified);
  await button.click();
  await page
    .getByText(signed ? "설치 파일 서명이 유효하지 않습니다." : "다운로드한 파일의 체크섬이 일치하지 않습니다.")
    .waitFor();
});
test("M26 갱신 인증서 확인 후 기존 인증서 교체", () => {
  const prior = {
    fingerprint: "before",
    expires: Date.now() + 100000,
    pending: { identity: { fingerprint: "after" } },
  };
  const device = { identity: prior };
  rollover(device, { fingerprint256: "unknown" });
  assert.equal(device.identity, prior);
  rollover(device, { fingerprint256: "after" });
  assert.equal(device.identity.fingerprint, "after");
});
