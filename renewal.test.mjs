import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { X509Certificate } from "node:crypto";
import tls from "node:tls";
import { once } from "node:events";
import {
  initializePKI,
  configure,
  renewLeaf,
  followLeaf,
  clientTLS,
} from "./identity.mjs";
test("M66 동일 CA와 키로 서버 인증서 갱신 및 TLS 무중단 재적용", async (t) => {
  const dir = fs.mkdtempSync(".state-test-pki-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  initializePKI(dir, "127.0.0.1");
  process.env.FLOW_PKI_DIR = dir;
  configure();
  const read = (name) => fs.readFileSync(dir + "/" + name);
  const server = tls.createServer(
    { ...clientTLS(), cert: read("server.pem"), key: read("server.key") },
    (s) => s.end(),
  );
  followLeaf(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const peer = async () => {
    const s = tls.connect({
      host: "127.0.0.1",
      port: server.address().port,
      ca: read("ca.pem"),
    });
    await once(s, "secureConnect");
    const id = s.getPeerCertificate().fingerprint256;
    s.destroy();
    return id;
  };
  const original = await peer();
  assert.equal(renewLeaf(dir), false);
  const future = Date.now() + 340 * 86400000;
  assert.equal(renewLeaf(dir, future), true);
  const cert = new X509Certificate(read("server.pem"));
  assert.notEqual(cert.fingerprint256, original);
  await new Promise((r) => setTimeout(r, 5300));
  assert.equal(await peer(), cert.fingerprint256);
  fs.renameSync(dir + "/ca.key", dir + "/ca.key.bak");
  assert.throws(() => renewLeaf(dir, future));
  assert.equal(await peer(), cert.fingerprint256);
});
