import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import fs from "node:fs";
export async function capture(password) {
  const base = "http://127.0.0.1:13016";
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1290 },
    });
    const res = await page.request.post(base + "/login", {
      data: { user: "admin", password },
      maxRedirects: 0,
    });
    assert.equal(res.status(), 200);
    await page.goto(base + "/d/flow-m16/m16?from=now-10m&to=now&kiosk");
    await page
      .getByText("MQTT 연결", { exact: true })
      .first()
      .waitFor({ timeout: 15000 });
    await page.waitForFunction(
      () => document.querySelectorAll("canvas").length >= 8,
      null,
      { timeout: 15000 },
    );
    await page.waitForTimeout(1300);
    fs.mkdirSync("recordings/m16", { recursive: true });
    await page.screenshot({
      path: "recordings/m16/dashboard.png",
      fullPage: true,
    });
  } finally {
    await browser.close();
  }
}
