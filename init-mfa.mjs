import { randomBytes } from "node:crypto";
import fs from "node:fs";
const file = process.env.FLOW_ADMIN_OTP_FILE;
if (!file || !process.stdout.isTTY)
  throw Error("로컬 터미널에서 FLOW_ADMIN_OTP_FILE을 지정하세요.");
const key = randomBytes(20);
fs.writeFileSync(file, key, { flag: "wx", mode: 0o600 });
const bits = Array.from(key, (x) => x.toString(2).padStart(8, "0")).join("");
const secret = bits
  .match(/.{5}/g)
  .map((x) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[parseInt(x, 2)])
  .join("");
console.log(
  "인증 앱 수동 등록 · Flow Platform 관리자 · 시간 기반 6자리 · 30초",
);
console.log(secret);
