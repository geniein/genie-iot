import fs from "node:fs";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
export function backupKey(file = process.env.FLOW_BACKUP_KEY_FILE) {
  if (!file) throw Error("FLOW_BACKUP_KEY_FILE 설정이 필요합니다.");
  const key = fs.readFileSync(file);
  if (key.length !== 32) throw Error("백업 키 형식을 확인하세요.");
  return key;
}
export function seal(key, label, data) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(label));
  const payload = Buffer.concat([
    cipher.update(gzipSync(JSON.stringify(data))),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), payload]);
}
export function open(key, label, blob, maxOutputLength = 48 * 1024 * 1024) {
  const decipher = createDecipheriv("aes-256-gcm", key, blob.subarray(0, 12));
  decipher.setAAD(Buffer.from(label));
  decipher.setAuthTag(blob.subarray(12, 28));
  const packed = Buffer.concat([
    decipher.update(blob.subarray(28)),
    decipher.final(),
  ]);
  return JSON.parse(gunzipSync(packed, { maxOutputLength }));
}

// Bind each encrypted environment to its storage location so rows cannot be swapped.
export function environment(value, label, reading = false) {
  if (!value) return value;
  if (reading && !Object.hasOwn(value, "$flowEnv")) return value;
  const file = process.env.FLOW_ENV_KEY_FILE;
  if (!file) {
    if (reading) throw Error("FLOW_ENV_KEY_FILE 설정이 필요합니다.");
    return value;
  }
  const key = backupKey(file);
  return reading
    ? open(key, "env/" + label, Buffer.from(value.$flowEnv, "base64"))
    : { $flowEnv: seal(key, "env/" + label, value).toString("base64") };
}
