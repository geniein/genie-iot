import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
export function tlsFixture(dir, san = "IP:127.0.0.1", days = 1) {
  const cwd = path.resolve(dir);
  const ssl = (...args) =>
    execFileSync("openssl", args, { cwd, stdio: "pipe" });
  fs.writeFileSync(
    cwd + "/extensions",
    "subjectAltName=" +
      san +
      "\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n",
  );
  fs.writeFileSync(
    cwd + "/ca.cnf",
    "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n",
  );
  ssl(
    "req",
    "-new",
    "-x509",
    "-config",
    "ca.cnf",
    "-nodes",
    "-days",
    String(days),
    "-newkey",
    "rsa:2048",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
    "-subj",
    "/CN=Local test CA",
  );
  ssl(
    "req",
    "-new",
    "-nodes",
    "-newkey",
    "rsa:2048",
    "-keyout",
    "server.key",
    "-out",
    "server.csr",
    "-subj",
    "/CN=127.0.0.1",
  );
  ssl(
    "x509",
    "-req",
    "-in",
    "server.csr",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-CAcreateserial",
    "-out",
    "server.pem",
    "-days",
    String(days),
    "-extfile",
    "extensions",
  );
  return {
    MQTT_CERT: cwd + "/server.pem",
    MQTT_KEY: cwd + "/server.key",
    MQTT_CA: cwd + "/ca.pem",
    MQTT_HOST: "127.0.0.1",
    MQTT_BIND: "127.0.0.1",
    MQTT_TLS_PORT: "48883",
    EDITOR_TLS_PORT: "49443",
  };
}
