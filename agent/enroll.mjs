import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  X509Certificate,
} from "node:crypto";
import { fileURLToPath } from "node:url";
export async function enroll(dir, host, port, code, renew = false) {
  const read = (name) => fs.readFileSync(path.join(dir, name));
  const write = (name, data) =>
    fs.writeFileSync(path.join(dir, name), data, {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
  const pem = renew
    ? read("device.key")
    : generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export(
        { type: "pkcs8", format: "pem" },
      );
  if (
    !renew &&
    ["device.token", "device.pem", "device.key"].some((f) =>
      fs.existsSync(path.join(dir, f)),
    )
  )
    throw Error("기존 등록 파일을 확인하세요.");
  const key = createPrivateKey(pem);
  const publicKey = createPublicKey(key).export({
    type: "spki",
    format: "pem",
  });
  const auth = renew ? read("device.token").toString().trim() : code;
  if (!/^[0-9a-f]{48}$/.test(auth)) throw Error("등록 코드를 확인하세요.");
  const result = await new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: host,
        port,
        method: "POST",
        path: "/enroll",
        ca: read("ca.pem"),
        ...(renew ? { cert: read("device.pem"), key: pem } : {}),
        headers: {
          authorization: "Bearer " + auth,
          "content-type": "application/json",
        },
        signal: AbortSignal.timeout(12000),
      },
      (res) => {
        let body = "";
        res.on("data", (b) => (body += b));
        res.on("error", reject);
        res.on("end", () => {
          try {
            if (res.statusCode !== 200)
              throw Error("등록 또는 갱신이 거절됐습니다.");
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify({ renew, publicKey }));
  });
  const cert = new X509Certificate(result.cert);
  if (
    !cert.checkPrivateKey(key) ||
    !cert.verify(new X509Certificate(read("ca.pem")).publicKey)
  )
    throw Error("장치 인증서 확인 실패");
  if (!renew) {
    write("device.key", pem);
    write("device.token", result.secret);
  }
  const tmp = "device.pem." + process.pid;
  write(tmp, result.cert);
  fs.renameSync(path.join(dir, tmp), path.join(dir, "device.pem"));
  return {
    id: result.id,
    expires: cert.validTo,
    fingerprint: cert.fingerprint256,
  };
}
if (path.resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  const [dir, host, port = "9443", mode] = process.argv.slice(2);
  if (!dir || !host)
    throw Error("node agent/enroll.mjs <config> <host> [port] [renew]");
  const renew = mode === "renew";
  let code = "";
  if (!renew) {
    if (process.stdin.isTTY)
      throw Error("등록 코드는 파일 또는 파이프로 표준 입력에 전달하세요.");
    for await (const b of process.stdin) code += b;
  }
  console.log(await enroll(dir, host, +port, code.trim(), renew));
}
