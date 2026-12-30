import fs from "node:fs";
import path from "node:path";
import {
  createPublicKey,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  X509Certificate,
} from "node:crypto";
import { execFileSync } from "node:child_process";
import { isIP } from "node:net";
const ssl =
  process.env.FLOW_OPENSSL ||
  (process.platform === "darwin" && fs.existsSync("/opt/homebrew/bin/openssl")
    ? "/opt/homebrew/bin/openssl"
    : "openssl");
function run(dir, ...args) {
  return execFileSync(ssl, args, {
    cwd: dir,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5000,
    encoding: "utf8",
  });
}
function pair(dir, name) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  fs.writeFileSync(
    path.join(dir, name + ".key"),
    privateKey.export({ format: "pem", type: "pkcs8" }),
    { flag: "wx", mode: 0o600 },
  );
  return publicKey;
}
export function initializePKI(dir, host) {
  if (!host || (!isIP(host) && !/^([a-z0-9-]+\.)*[a-z0-9-]+$/i.test(host)))
    throw Error("서버 주소를 확인하세요.");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  pair(dir, "ca");
  run(
    dir,
    "req",
    "-new",
    "-x509",
    "-key",
    "ca.key",
    "-out",
    "ca.pem",
    "-days",
    "3650",
    "-subj",
    "/CN=Flow Device CA",
    "-addext",
    "basicConstraints=critical,CA:TRUE,pathlen:0",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
  );
  const pub = pair(dir, "server");
  fs.writeFileSync(
    path.join(dir, "server.pem"),
    sign(
      dir,
      "flow-server",
      pub,
      "serverAuth\nsubjectAltName=" + (isIP(host) ? "IP:" : "DNS:") + host,
      365,
    ),
    { flag: "wx" },
  );
}
function sign(dir, id, pub, usage, days) {
  const tmp = fs.mkdtempSync(path.join(path.resolve(dir), "issue-"));
  try {
    fs.writeFileSync(tmp + "/pub", pub.export({ type: "spki", format: "pem" }));
    fs.writeFileSync(
      tmp + "/ext",
      "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=" +
        usage +
        "\n",
    );
    return run(
      dir,
      "x509",
      "-new",
      "-force_pubkey",
      tmp + "/pub",
      "-subj",
      "/CN=" + id,
      "-CA",
      "ca.pem",
      "-CAkey",
      "ca.key",
      "-set_serial",
      "0x" + randomBytes(16).toString("hex"),
      "-days",
      String(days),
      "-extfile",
      tmp + "/ext",
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
export function issue(id, pem) {
  if (
    !process.env.FLOW_PKI_DIR ||
    typeof pem !== "string" ||
    pem.length > 512 ||
    !pem.startsWith("-----BEGIN PUBLIC KEY-----")
  )
    throw Error("공개키를 확인하세요.");
  const pub = createPublicKey(pem);
  if (pub.asymmetricKeyDetails?.namedCurve !== "prime256v1")
    throw Error("P-256 공개키가 필요합니다.");
  const cert = sign(process.env.FLOW_PKI_DIR, id, pub, "clientAuth", 90);
  const x = new X509Certificate(cert);
  return {
    cert,
    identity: {
      fingerprint: x.fingerprint256,
      expires: Date.parse(x.validTo),
      issued: Date.now(),
    },
  };
}
export function configure() {
  const dir = process.env.FLOW_PKI_DIR;
  if (!dir) return;
  for (const name of ["ca.key", "ca.pem"]) fs.accessSync(path.join(dir, name));
  process.env.MQTT_CERT ??= path.join(dir, "server.pem");
  process.env.MQTT_KEY ??= path.join(dir, "server.key");
}
export function clientTLS() {
  return process.env.FLOW_PKI_DIR
    ? {
        ca: fs.readFileSync(path.join(process.env.FLOW_PKI_DIR, "ca.pem")),
        requestCert: true,
        rejectUnauthorized: false,
      }
    : {};
}
export function permits(d, socket) {
  if (!d || d.disabled) return false;
  if (!d.identity) return true;
  return !!(
    socket?.authorized &&
    [d.identity, d.identity.pending?.identity].some(
      (x) =>
        x &&
        x.expires > Date.now() &&
        socket.getPeerCertificate?.()?.fingerprint256 === x.fingerprint,
    )
  );
}
export function rollover(d, peer) {
  const old = d.identity;
  if (!old || !peer || d.disabled) return;
  if (old.pending?.identity.fingerprint === peer.fingerprint256) {
    d.identity = old.pending.identity;
    return "장치 인증서 자동 갱신 완료";
  }
  if (
    !old.pending &&
    old.fingerprint === peer.fingerprint256 &&
    old.expires > Date.now() &&
    (old.requested || old.expires - Date.now() <= 14 * 86400000)
  ) {
    const pem = peer.publicKey.export({ format: "pem", type: "spki" });
    d.identity = { ...old, pending: issue(d.id, pem) };
    return "장치 인증서 자동 갱신 준비";
  }
}

export function enrollmentHost() {
  try {
    const file =
      process.env.MQTT_CERT ||
      path.join(process.env.FLOW_PKI_DIR, "server.pem");
    const cert = new X509Certificate(fs.readFileSync(file));
    return (
      cert.subjectAltName
        ?.split(", ")
        .map((s) => /^(?:DNS|IP Address):([a-zA-Z0-9.-]+)$/.exec(s)?.[1])
        .find(Boolean) || ""
    );
  } catch {
    return "";
  }
}

// Only renew the platform's own single-SAN leaf. Never replace trust anchors.
export function renewLeaf(dir, now = Date.now()) {
  const file = path.join(dir, "server.pem");
  const old = new X509Certificate(fs.readFileSync(file));
  if (Date.parse(old.validTo) - now > 30 * 86400000) return false;
  const ca = new X509Certificate(fs.readFileSync(path.join(dir, "ca.pem")));
  const remaining = Math.floor((Date.parse(ca.validTo) - now) / 86400000) - 1;
  const san = /^(DNS|IP Address):([a-zA-Z0-9.:-]+)$/.exec(old.subjectAltName);
  if (
    remaining <= 30 ||
    Date.parse(ca.validFrom) > now ||
    !ca.ca ||
    !old.verify(ca.publicKey) ||
    old.subject !== "CN=flow-server" ||
    !san
  )
    throw Error("CA 또는 서버 인증서를 확인하세요.");
  const [, type, host] = san;
  if (type === "IP Address" ? !isIP(host) : !/^[a-zA-Z0-9.-]+$/.test(host))
    throw Error("서버 주소 형식 오류");
  const pem = sign(
    dir,
    "flow-server",
    old.publicKey,
    "serverAuth\nsubjectAltName=" + (type === "DNS" ? "DNS:" : "IP:") + host,
    Math.min(365, remaining),
  );
  const cert = new X509Certificate(pem);
  if (
    !cert.verify(ca.publicKey) ||
    cert.subjectAltName !== old.subjectAltName ||
    !cert.checkPrivateKey(
      createPrivateKey(fs.readFileSync(path.join(dir, "server.key"))),
    )
  )
    throw Error("인증서 검증 실패");
  const tmp = file + "." + randomBytes(12).toString("hex");
  try {
    fs.writeFileSync(tmp, pem, { mode: 0o600, flag: "wx", flush: true });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return true;
}
export const renewal = { enabled: false };
export function maintainPKI() {
  const dir = process.env.FLOW_PKI_DIR;
  if (
    !dir ||
    process.env.MQTT_CERT !== path.join(dir, "server.pem") ||
    process.env.MQTT_KEY !== path.join(dir, "server.key") ||
    process.env.FLOW_AUTO_RENEW === "0"
  )
    return;
  renewal.enabled = true;
  function check() {
    renewal.checked = Date.now();
    try {
      if (renewLeaf(dir)) renewal.renewed = Date.now();
      renewal.failed = false;
    } catch {
      renewal.failed = true;
      console.error("서버 인증서 자동 갱신 실패 · CA와 서버 키를 확인하세요.");
    }
  }
  check();
  setInterval(check, 3600000).unref();
}
export function followLeaf(server) {
  const file = process.env.MQTT_CERT;
  if (
    !file ||
    !process.env.FLOW_PKI_DIR ||
    file !== path.join(process.env.FLOW_PKI_DIR, "server.pem")
  )
    return;
  let active = fs.readFileSync(file);
  const timer = setInterval(() => {
    try {
      const cert = fs.readFileSync(file);
      if (active.equals(cert)) return;
      const options = clientTLS();
      const ca = new X509Certificate(options.ca);
      if (!new X509Certificate(cert).verify(ca.publicKey)) throw Error();
      server.setSecureContext({
        ...options,
        key: fs.readFileSync(process.env.MQTT_KEY),
        cert,
        minVersion: "TLSv1.2",
      });
      active = cert;
    } catch {
      console.error("TLS 인증서 재적용 실패");
    }
  }, 5000);
  timer.unref();
  server.once("close", () => clearInterval(timer));
}
