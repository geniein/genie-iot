import { chromium } from "playwright-core";
import { testAdmin } from "./test-admin.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { connect } from "./storage.mjs";
import { hash } from "./fleet.mjs";
async function eventually(check, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await wait(300);
  }
  assert.fail(
    "시간 내 예상 상태에 도달하지 못했습니다. " +
      check.toString().slice(0, 130),
  );
}
async function stop(p, signal = "SIGTERM") {
  if (p && p.exitCode === null && p.signalCode === null) {
    p.kill(signal);
    await once(p, "exit");
  }
}
test("호스팅 이관 및 네트워크 정책", { timeout: 115000 }, async (t) => {
  const env = {
    ...process.env,
    STATE: fs.mkdtempSync(".state-test-"),
    PORT: "43114",
  };
  const protectedRun=process.env.FLOW_TEST_PROTECTED==="1";
  if(protectedRun) env.FLOW_DOCKER_POLICY_FILE=path.resolve(env.STATE,"docker-policy.json");
  let server, admin;
  const names = [];
  const docker = (...args) =>
    execFileSync("docker", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const startServer = async () => {
    server = spawn(process.execPath, ["server.mjs"], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    admin = await testAdmin(server, env);
  };
  t.after(async () => {
    await stop(server);
    await wait(1800);
    for (const name of names) {
      try {
        docker("rm", "-f", name + "-guard");
      } catch {}
      try {
        docker("rm", "-f", name);
      } catch {}
      try {
        docker("volume", "rm", name + "-data");
      } catch {}
    }
    const sql = await connect();
    await sql.query(
      "DROP SCHEMA IF EXISTS flow_" +
        hash(path.resolve(env.STATE)).slice(0, 20) +
        " CASCADE",
    );
    await sql.end();
    fs.rmSync(env.STATE, { recursive: true, force: true });
  });
  await startServer();
  const call = async (route, data = {}, code = 200) => {
    const r = await fetch("http://127.0.0.1:43114/" + route, {
      method: "POST",
      headers: { authorization: "Bearer " + admin },
      body: JSON.stringify(data),
    });
    assert.equal(r.status, code, await r.clone().text());
    return r.json();
  };
  const healthPath = "/health";
  function flow(value) {
    return [
      { id: "a", type: "tab", label: "Health" },
      {
        id: "b",
        z: "a",
        type: "http in",
        method: "get",
        url: healthPath,
        wires: [["c"]],
      },
      {
        id: "c",
        z: "a",
        type: "function",
        outputs: 1,
        func:
          "msg.payload='" +
          value +
          "';msg.statusCode=msg.payload==='candidate' && env.get('FLOW_TEST')==='bad'?503:200;return msg;",
        wires: [["d"]],
      },
      { id: "d", z: "a", type: "http response", wires: [] },
    ];
  }
  const list = () => call("devices");
  const peer = docker(
    "run",
    "--rm",
    "-d",
    "node:24-bookworm-slim",
    "node",
    "-e",
    "for(const port of [1883,502])require('net').createServer(s=>{s.on('error',()=>{});s.resume()}).listen(port)",
  );
  t.after(() => {
    try {
      docker("rm", "-f", peer);
    } catch {}
  });
  const ip = docker("inspect", "-f", "{{.NetworkSettings.IPAddress}}", peer);
  if(protectedRun)fs.writeFileSync(env.FLOW_DOCKER_POLICY_FILE,JSON.stringify({
    allowedNodes:["tab","http in","function","http response"],tcp:[{ip,port:1883}]
  }));
  const op = (action, body, code) =>
    call("operations", { action, team: "기본 팀", ...body }, code);
  const { id } = await call("register", { name: "Local", port: 41899 });
  const read = async () => (await list())[0];
  await call("command", {
    action: "deploy",
    id,
    flows: flow("hello"),
    healthPath,
  });
  await eventually(
    async () => (await read()).versions[0].outcome === "success",
  );
  const root = fs.readdirSync(env.STATE).find((v) => /^[a-f0-9]{16}$/.test(v));
  const ctx = path.join(env.STATE, root, "context", "global");
  fs.mkdirSync(ctx, { recursive: true });
  fs.writeFileSync(ctx + "/global.json", '{"test":42}');
  const { id: stack } = await op("stack", { tag: "flow-platform-runtime:0.7" });
  const migrate = {
    id,
    stack,
    migrate: true,
    expected: (await read()).generation,
  };
  await op(
    "runtime",
    { ...migrate, network: { mode: "restricted", rules: [] } },
    400,
  );
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 900 },
    });
    page.setDefaultTimeout(8000);
    await page.goto("http://127.0.0.1:43114/#" + admin);
    await page.locator("nav").getByText("인프라 운영").click();
    for (const tab of [
      "Agent 릴리스",
      "업데이트 캠페인",
      "런타임 및 네트워크",
    ]) {
      await page.getByRole("button", { name: tab, exact: true }).click();
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        tab,
      );
    }
    await page.locator("select[name=stack]").selectOption(stack);
    await page.getByLabel("외부 통신").selectOption("restricted");
    await page.getByLabel("대상 IP").fill(ip);
    await page.getByText("Docker로 이관", { exact: true }).click();
    await page.click(".action-dialog [data-confirm]");
    await eventually(async () => !!(await read()).migration, 5000);
  } finally {
    await browser.close();
  }
  const name =
    "fp-red-" +
    hash(
      path.resolve(
        env.STATE,
        "migration-" + (await read()).migration.key,
        root,
      ),
    ).slice(0, 24);
  names.push(name);
  await eventually(async () => {
    const d = await read();
    if (!d.migration.active && d.migration.phase !== "done")
      throw Error(JSON.stringify([d.migration, d.failure, d.logs?.slice(-3)]));
    return d.migration.phase === "done";
  }, 50000);
  assert.equal(
    await (await fetch("http://127.0.0.1:41899/health")).text(),
    "hello",
  );
  assert.equal(
    JSON.parse(docker("exec", name, "cat", "/data/context/global/global.json"))
      .test,
    42,
  );
  const contact = (port) =>
    docker(
      "exec",
      name,
      "node",
      "-e",
      "const s=require('net').connect(" +
        port +
        ",'" +
        ip +
        "',()=>{console.log('allowed');process.exit()});s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),1500)",
    );
  assert.equal(contact(1883), "allowed");
  assert.throws(() => contact(502));
  if(protectedRun){
    assert.equal(docker("exec",name,"node","-p","require('/tmp/settings.cjs').externalModules.palette.allowInstall"),"false");
    const initial=docker("inspect","-f","{{.Id}}",name);
    docker("stop","-t","1",name+"-guard");
    await eventually(async()=>{
      try{return docker("inspect","-f","{{.Id}}",name)!==initial;}catch{return true;}
    },20000);
    return;
  }
  const alt = process.env.TEST_ALT_STACK
    ? await op("stack", { tag: process.env.TEST_ALT_STACK })
    : { id: stack };
  await op("runtime", {
    id,
    stack: alt.id,
    network: { mode: "bridge" },
    expected: (await read()).generation,
  });
  await eventually(async () => {
    const d = await read();
    return d.applied === d.generation && d.status === "실행 중" && !d.failure;
  });
  assert.equal(contact(502), "allowed");
  const info = await call("overview");
  const actual = info.catalog.find((x) => x.id === alt.id);
  assert.equal((await read()).runtimeImage, actual.digest);
  assert.equal(
    docker(
      "exec",
      name,
      "node",
      "-p",
      "require('node-red/package.json').version",
    ),
    actual.redVersion,
  );
  if (process.env.TEST_ALT_STACK)
    assert.notEqual(
      actual.redVersion,
      info.catalog.find((x) => x.id === stack).redVersion,
    );
  await stop(server);
  await wait(1800);
  await startServer();
  await eventually(async () => {
    const d = await read();
    return (
      d.migration.phase === "done" &&
      d.status === "실행 중" &&
      d.runtimeImage === actual.digest
    );
  });
  assert.equal(contact(502), "allowed");
});
