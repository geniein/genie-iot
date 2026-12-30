import { clientTLS, permits,followLeaf } from "./identity.mjs";
import { Aedes } from "aedes";
import net from "node:net";
import tls from "node:tls";
import fs from "node:fs";
import { hash } from "./fleet.mjs";
export async function startBroker(store, port, sync) {
  const lookup = (c) => {
    const d = store.remote ? c?.cached : c && store.byKey.get(c.identity);
    return permits(d, c?.conn) ? d : null;
  };
  const broker = await Aedes.createBroker({
    maximumPacketSize: 4000000,
    maxClientsIdLength: 64,
    authenticate(c, name, password, cb) {
      c.identity = hash(password || "");
      const finish = () =>
        cb(
          null,
          !!lookup(c) &&
            name === "device" &&
            c.id === c.identity.slice(0, 22) &&
            c.clean,
        );
      if (store.remote)
        store.remote(c).then(
          (d) => {
            c.cached = d;
            finish();
          },
          () => cb(null, false),
        );
      else finish();
    },
    authorizeSubscribe(c, sub, cb) {
      cb(null, lookup(c) && sub.topic === c.id + "/desired" ? sub : null);
    },
    authorizePublish(c, p, cb) {
      cb(
        lookup(c) && !p.retain && p.topic === c.id + "/report"
          ? null
          : Error("denied"),
      );
    },
    authorizeForward(c, p) {
      return lookup(c) && p.topic === c.id + "/desired" ? p : null;
    },
  });
  broker.on("publish", async (p, c) => {
    if (!c || !lookup(c) || p.topic !== c.id + "/report") return;
    try {
      const { report, seq } = JSON.parse(p.payload.toString());
      const device = lookup(c);
      const cmd = store.remote
        ? await store.remote(c, report, true)
        : sync(
            device,
            report,
            "MQTT",
            device?.identity ? c.conn.getPeerX509Certificate?.() : null,
          );
      if (cmd)
        broker.publish(
          {
            topic: c.id + "/desired",
            payload: Buffer.from(JSON.stringify({ ...cmd, seq })),
            qos: 0,
            retain: false,
          },
          () => {},
        );
    } catch (e) {
      if (store.remote) c.close();
      console.error("MQTT report", e.message);
    }
  });
  const server = net.createServer(broker.handle);
  server.listen(port, "127.0.0.1");
  let remote;
  if (process.env.MQTT_CERT) {
    remote = tls.createServer(
      {
        key: fs.readFileSync(process.env.MQTT_KEY),
        cert: fs.readFileSync(process.env.MQTT_CERT),
        ...clientTLS(),
        minVersion: "TLSv1.2",
      },
      broker.handle,
    );
    followLeaf(remote);
    remote.listen(
      Number(process.env.MQTT_TLS_PORT || 8883),
      process.env.MQTT_BIND || "127.0.0.1",
    );
  }
  return () => {
    server.close();
    remote?.close();
    broker.close();
  };
}
