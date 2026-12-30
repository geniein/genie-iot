import { fork } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { permits } from "./identity.mjs";
export function pair(store, port, sync) {
  const workers = new Set();
  let active,
    closing = false;
  function promote() {
    if (active || closing) return;
    active = workers.values().next().value;
    active?.send({ port });
  }
  function add() {
    if (closing) return;
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([k]) => k.startsWith("MQTT_") || k === "FLOW_PKI_DIR",
      ),
    );
    const child = fork("./broker-node.mjs", [], {
      env,
      serialization: "advanced",
    });
    workers.add(child);
    child.on("error", () => child.kill());
    child.on("exit", () => {
      workers.delete(child);
      if (active === child) active = null;
      promote();
      if (!closing) setTimeout(add, 1000);
    });
    child.on("message", ({ key, raw, id, report, publish, ready }) => {
      if (closing || active !== child) return;
      if (ready) {
        process.send?.({ broker: child.pid, owner: process.pid });
        return;
      }
      try {
        const d = store.byKey.get(key);
        const peer = raw ? new X509Certificate(raw) : null;
        if (!permits(d, { authorized: !!peer, getPeerCertificate: () => peer }))
          throw Error();
        const value = publish
          ? sync(d, report, "MQTT", d.identity ? peer : null)
          : {
              identity:
                peer && d.identity
                  ? {
                      fingerprint: peer.fingerprint256,
                      expires: Date.parse(peer.validTo),
                    }
                  : null,
            };
        child.send({ id, value });
      } catch {
        child.send({ id, error: true });
      }
    });
    promote();
  }
  add();
  add();
  return () => {
    closing = true;
    for (const child of workers) child.kill();
  };
}
