import { createHash, createPublicKey, verify } from "node:crypto";
export const digest = (b) => createHash("sha256").update(b).digest("hex");
export function verifyPackage({ manifest, signature, data }, pem) {
  const { app, version, arch, runtime, sha256, size } = manifest;
  const key = createPublicKey(pem);
  if (
    key.asymmetricKeyType !== "ed25519" ||
    !verify(
      null,
      Buffer.from(JSON.stringify(manifest)),
      key,
      Buffer.from(signature, "base64"),
    )
  )
    throw Error("서명 검증 실패");
  const bytes = Buffer.from(data, "base64");
  if (
    manifest.format !== "flow-linux-v1" ||
    typeof app !== "string" ||
    !/^[a-z][a-z0-9-]{0,39}$/.test(app) ||
    typeof version !== "string" ||
    !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) ||
    !["arm64", "x64"].includes(arch) ||
    !["native", "node", "python", "java", "dotnet"].includes(runtime) ||
    !size ||
    size !== bytes.length ||
    size > 8 * 1024 * 1024 ||
    digest(bytes) !== sha256
  )
    throw Error("패키지 형식 또는 해시 오류");
  return bytes;
}

export const CHUNK = 4 * 1024 * 1024,
  MAX_BYTES = 4 * 1024 ** 3;
export function verifyRelease({ manifest: m, signature }, pem) {
  const key = createPublicKey(pem),
    encoded = Buffer.from(JSON.stringify(m));
  if (
    encoded.length > 512 * 1024 ||
    key.asymmetricKeyType !== "ed25519" ||
    typeof signature !== "string" ||
    signature.length !== 88 ||
    !verify(null, encoded, key, Buffer.from(signature, "base64"))
  )
    throw Error("패키지 서명 오류");
  const hex = (x) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
  if (
    m.format !== "flow-release-v2" ||
    typeof m.app !== "string" ||
    !/^[a-z][a-z0-9-]{0,39}$/.test(m.app) ||
    typeof m.version !== "string" ||
    !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(m.version) ||
    !["x64", "arm64"].includes(m.arch) ||
    !["win32", "linux", "darwin"].includes(m.platform) ||
    !["host", "native", "node", "python", "java", "dotnet"].includes(
      m.runtime,
    ) ||
    (m.runtime !== "host" && m.platform !== "linux") ||
    !Number.isSafeInteger(m.size) ||
    m.size <= 0 ||
    m.size > MAX_BYTES ||
    !hex(m.sha256) ||
    !Array.isArray(m.chunks) ||
    m.chunks.length !== Math.ceil(m.size / CHUNK) ||
    !m.chunks.every(hex) ||
    !Array.isArray(m.files) ||
    !m.files.length ||
    m.files.length > 2048
  )
    throw Error("패키지 규격 오류");
  const names = new Set();
  let total = 0;
  for (const { name, size } of m.files) {
    if (
      typeof name !== "string" ||
      name.length > 220 ||
      name
        .split("/")
        .some(
          (p) =>
            !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(p) ||
            p.endsWith(".") ||
            /^(con|nul|prn|aux|com[0-9]|lpt[0-9])(\.|$)/i.test(p),
        ) ||
      names.has(name.toLowerCase()) ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > m.size
    )
      throw Error("패키지 파일 경로 또는 크기 오류");
    names.add(name.toLowerCase());
    total += size;
  }
  if (
    total !== m.size ||
    !m.files.some((f) => f.name === m.entry && f.size > 0) ||
    (m.platform === "win32" && !/\.exe$/i.test(m.entry))
  )
    throw Error("실행 파일을 확인하세요.");
  return digest(encoded);
}
export function verifyChunk(m, index, bytes) {
  if (
    !Number.isInteger(index) ||
    index < 0 ||
    index >= m.chunks.length ||
    bytes.length !== Math.min(CHUNK, m.size - index * CHUNK) ||
    digest(bytes) !== m.chunks[index]
  )
    throw Error("전송 조각 무결성 오류");
}
