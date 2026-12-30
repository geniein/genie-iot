import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import { hash } from "./fleet.mjs";
import { connect } from "./storage.mjs";
import { testAdmin } from "./test-admin.mjs";

// Check text against the nearest opaque background, including nested badges.
function contrast() {
  const failures = new Set();
  const channels = (s) => s.match(/[.\d]+/g)?.map(Number) || [];
  const luminance = (rgb) =>
    rgb.slice(0, 3).reduce((sum, v, i) => {
      const x = v / 255;
      return (
        sum +
        [0.2126, 0.7152, 0.0722][i] *
          (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
      );
    }, 0);
  const scope = document.querySelector("dialog[open]") || document.body;
  for (const el of scope.querySelectorAll("*")) {
    if (
      !el.getClientRects().length ||
      el.matches(":disabled") ||
      !Array.from(el.childNodes).some(
        (n) => n.nodeType === 3 && n.textContent.trim(),
      )
    )
      continue;
    const css = getComputedStyle(el);
    let bg;
    for (let p = el; p; p = p.parentElement) {
      const rgba = channels(getComputedStyle(p).backgroundColor);
      if (rgba.length === 3 || rgba[3] === 1) {
        bg = rgba;
        break;
      }
    }
    if (!bg) continue;
    const a = luminance(channels(css.color)),
      b = luminance(bg);
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const size = parseFloat(css.fontSize);
    if (
      ratio <
        (size >= 24 || (size >= 18.67 && Number(css.fontWeight) >= 700)
          ? 3
          : 4.5) ||
      b > 0.7
    )
      failures.add(
        [el.tagName, el.className, css.color, bg.join(), ratio.toFixed(2)].join(
          " ",
        ),
      );
  }
  return [...failures];
}
test("Chrome theme persistence, navigation, contrast and dialogs", async (t) => {
  const env = {
    ...process.env,
    STATE: fs.mkdtempSync(".state-test-"),
    PORT: "43176",
  };
  const server = spawn(process.execPath, ["server.mjs"], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  let browser;
  t.after(async () => {
    await browser?.close();
    if (server.exitCode === null && server.signalCode === null) {
      server.kill();
      await once(server, "exit");
    }
    const db = await connect();
    try {
      await db.query(
        "DROP SCHEMA IF EXISTS flow_" +
          hash(path.resolve(env.STATE)).slice(0, 20) +
          " CASCADE",
      );
    } finally {
      await db.end();
      fs.rmSync(env.STATE, { recursive: true, force: true });
    }
  });
  const admin = await testAdmin(server, env);
  const url = "http://127.0.0.1:" + env.PORT + "/";
  const call = async (route, data, key = admin) => {
    const r = await fetch(url + route, {
      method: "POST",
      headers: { authorization: "Bearer " + key },
      body: JSON.stringify(data),
    });
    assert.equal(r.status, 200, route);
    return r.json();
  };
  const { id, secret } = await call("register", { name: "공정 모니터 01" });
  await call("command", {
    id,
    action: "deploy",
    flows: [
      { id: "a", type: "tab", label: "공정" },
      {
        id: "b",
        type: "inject",
        name: "센서 측정",
        x: 110,
        y: 120,
        z: "a",
        wires: [["c"]],
      },
      {
        id: "c",
        type: "debug",
        name: "측정 결과",
        x: 360,
        y: 120,
        z: "a",
        wires: [],
      },
    ],
  });
  await call(
    "sync",
    {
      report: {
        status: "실행 중",
        current: 1,
        generation: 2,
        agent: "0.12.0",
        cpu: 22,
        total: 100,
        memory: 59,
        disk: 37,
        logs: ["Started flows"],
        managerCapable: true,
        guardCapable: true,
      },
    },
    secret,
  );
  browser = await chromium.launch({ channel: "chrome" });
  const p = await browser.newPage({
    viewport: { width: 1410, height: 960 },
    deviceScaleFactor: 1,
  });
  p.setDefaultTimeout(5500);
  const errors = new Set();
  p.on("pageerror", (e) => errors.add(e.message));
  const check = async (name) => {
    await p.evaluate(() => document.fonts.ready);
    for (const issue of await p.evaluate(contrast)) errors.add(issue);
    if (process.env.CAPTURE) {
      fs.mkdirSync("recordings/theme", { recursive: true });
      await p.screenshot({
        animations: "disabled",
        path: "recordings/theme/" + name + ".png",
      });
    }
  };
  await p.goto(url.replace("127.0.0.1", "localhost"));
  assert.equal(p.url(), url);
  const toggle = p.getByRole("button", { name: "다크 모드" });
  await toggle.click();
  await check("로그인");
  const language=p.locator(".language-picker");
  await language.selectOption("en");
  await p.getByRole("heading",{name:"Create the first administrator account"}).waitFor();
  assert.equal(await p.locator("html").getAttribute("lang"),"en");
  await p.getByLabel("Username",{exact:true}).fill("test-language");
  await language.selectOption("ko");
  assert.equal(await p.getByLabel("아이디",{exact:true}).inputValue(),"test-language");
  await p.goto(url + "#" + admin);
  await p.reload();
  await p.locator("nav").waitFor();
  assert.equal(
    await p.evaluate(() => document.documentElement.dataset.theme),
    "dark",
  );
  await p.locator(".resource-view .chart").first().waitFor();
  assert.equal(
    await p
      .locator(".resource-view .chart")
      .evaluateAll((nodes) => new Set(nodes.map((el) => el.offsetTop)).size),
    1,
  );
  const nav = p.locator("nav button");
  for (const name of (await nav.allTextContents()).map((s) => s.trim())) {
    await p.locator("nav").getByText(name, { exact: true }).click();
    await p.mouse.move(0, 0);
    await check(name);
    if (name === "개요") {
      await p.locator(".agent-summary .link").click();
      await check("장치상세");
    }
    if (name === "인프라 운영") {
      for (const label of (
        await p.locator(".ops > .row button").allTextContents()
      ).map((s) => s.trim())) {
        await p
          .locator(".ops > .row")
          .getByText(label, { exact: true })
          .click();
        await check(label);
      }
    }
    if (name === "플로우") {
      await p.click("#deploy");
      await p.locator("dialog[open]").waitFor();
      await check("배포확인");
      await p.keyboard.press("Escape");
    }
  }
  await p.locator("nav").getByText("인스턴스",{exact:true}).click();
  await p.click("#add");
  await check("등록");
  await p.keyboard.press("Escape");
  await p.setViewportSize({ width: 390, height: 844 });
  const mobile=p.getByLabel("화면 이동",{exact:true});
  await mobile.selectOption({label:"개요"});
  await check("모바일");
  assert.ok(
    await p.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  for (const label of await mobile.locator("option").allTextContents()) {
    await mobile.selectOption({label});
    await check("모바일-" + label);
    if (
      !(await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ))
    )
      errors.add("mobile overflow " + label);
  }
  await toggle.click();
  await p.reload();
  await p.locator("nav").waitFor();
  assert.equal(
    await p.evaluate(() => getComputedStyle(document.body).backgroundColor),
    "rgb(245, 247, 250)",
  );
  await language.selectOption("en");
  await p.reload();
  await p.getByRole("button",{name:"Dark mode",exact:true}).click();
  const englishMenu=p.getByLabel("Navigate",{exact:true});
  await englishMenu.selectOption({label:"Overview"});
  await p.getByRole("heading",{name:"Overview",exact:true}).waitFor();
  for (const label of await englishMenu.locator("option").allTextContents()){
    await englishMenu.selectOption({label});
    await check("en-mobile-"+label);
    if(!await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
      errors.add("mobile overflow "+label);
  }
  await p.setViewportSize({width:1410,height:960});
  await p.locator("nav button").first().waitFor();
  for(const name of await nav.allTextContents()){
    await p.locator("nav").getByRole("button",{name,exact:true}).click();
    await check("en-"+name);
    if(name==="Instances")await p.getByText("공정 모니터 01",{exact:true}).first().waitFor();
    if(name==="Flows"){
      await p.click("#deploy");
      await p.getByRole("alertdialog").waitFor();
      await p.getByRole("button",{name:"Cancel",exact:true}).last().click();
    }
  }
  await language.selectOption("ko");
  await p.locator("nav").getByText("개요",{exact:true}).waitFor();
  assert.deepEqual([...errors], []);
});
