import { startBroker } from "./mqtt.mjs";
const pending = new Map();
let seq = 0;
function remote(c, report, publish = false) {
  return new Promise((resolve, reject) => {
    if (pending.size >= 1024) return reject(Error("busy"));
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error("timeout"));
    }, 5000);
    pending.set(id, ({ value, error }) => {
      clearTimeout(timer);
      pending.delete(id);
      error ? reject(Error("denied")) : resolve(value);
    });
    process.send({
      id,
      key: c.identity,
      report,
      publish,
      raw: c.conn.authorized ? c.conn.getPeerX509Certificate()?.raw : null,
    });
  });
}
process.on("disconnect", () => process.exit());
process.on("message", async (msg) => {
  if (msg.port) {
    await startBroker({ remote }, msg.port);
    process.send({ ready: true });
    return;
  }
  pending.get(msg.id)?.(msg);
});
