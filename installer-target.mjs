// Only recommend a concrete 64-bit target when the browser confirms both hints.
export async function installerTarget(browser) {
  const hints = browser?.userAgentData;
  if (!hints?.getHighEntropyValues || hints.mobile) return null;
  try {
    const { platform, architecture, bitness } =
      await hints.getHighEntropyValues(["architecture", "bitness", "platform"]);
    const os = new Map([["macOS","darwin"],["Windows","win32"],["Linux","linux"]]).get(platform || hints.platform);
    const arch = architecture === "arm" ? "arm64" : architecture === "x86" ? "x64" : null;
    return os && arch && bitness === "64" ? `FlowAgent-${os}-${arch}.${os === "linux" ? "run" : os === "darwin" ? "pkg" : "exe"}` : null;
  } catch {
    return null;
  }
}
