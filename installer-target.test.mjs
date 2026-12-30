import test from "node:test";
import assert from "node:assert/strict";
import { installerTarget } from "./installer-target.mjs";

for (const [platform, architecture, file] of [
  ["Windows", "x86", "win32-x64.exe"],
  ["Linux", "x86", "linux-x64.run"],
  ["macOS", "arm", "darwin-arm64.pkg"],
  ["Linux", "arm", "linux-arm64.run"],
  ["Windows", "arm", "win32-arm64.exe"],
  ["macOS", "x86", "darwin-x64.pkg"],
]) {
  test(file, async () => {
    const hints = { platform, architecture, bitness: "64" };
    const browser = { userAgentData: { getHighEntropyValues: async () => hints } };
    assert.equal(await installerTarget(browser), "FlowAgent-" + file);
    hints.bitness = "32";
    assert.equal(await installerTarget(browser), null);
  });
}
test("no recommendation for missing, restricted, mobile or unknown targets", async () => {
  for (const hints of [undefined, {getHighEntropyValues: async () => {throw Error()}},
    ...[{mobile:true,platform:"Linux"}, {platform:"Android"}, {platform:"Linux",architecture:""}]
      .map(entry => ({mobile:entry.mobile, getHighEntropyValues:async()=>({architecture:"arm",bitness:"64",...entry})}))])
    assert.equal(await installerTarget({userAgentData:hints}), null);
});
