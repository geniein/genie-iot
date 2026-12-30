import fs from "node:fs";
import path from "node:path";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import { enroll } from "../enroll.mjs";

export function registration(host,code){
  if(typeof host!=="string" || typeof code!=="string") throw Error("등록 정보 형식 오류")
  if(code.startsWith("FP1:")){
    const parts=code.split(":")
    if(parts.length!==3 || (host && host!==parts[1])) throw Error("등록 서버가 일치하지 않습니다.")
    host=parts[1]
    code=parts[2]
  }
  if (
    !host ||
    host.length > 253 ||
    (!isIP(host) &&
      !host
        .split(".")
        .every((s) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s))) ||
    host.includes(":")
  )
    throw Error("서버 DNS 이름 또는 IPv4 주소를 입력하세요.");
  if (!/^[a-f0-9]{48}$/.test(code)) throw Error("등록 코드 형식을 확인하세요.");
  return {host,code};
}
export async function setup(root, host, code, port = 9443) {
  ({host,code}=registration(host,code))
  const dir = path.join(root, "config");
  fs.mkdirSync(dir, { mode: 0o700 });
  try {
    fs.copyFileSync(path.join(root, "ca.pem"), path.join(dir, "ca.pem"));
    fs.writeFileSync(path.join(dir, "host"), host, { mode: 0o600 });
    return await enroll(dir, host, port, code);
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}
if (path.resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const [host, code] = input.trimEnd().split(/\r?\n/);
  try {
    const device = await setup(process.cwd(), host, code || "");
    console.log("등록 완료", device.id, device.expires);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
