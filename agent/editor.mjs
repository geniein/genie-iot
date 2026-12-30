// This helper is started by the Rust supervisor only during developer mode.
import fs from "node:fs";
import WebSocket from "ws";
const remote = process.env.MQTT_HOST;
const origin = remote
  ? "wss://" + remote + ":" + (process.env.EDITOR_TLS_PORT || 9443)
  : "ws://127.0.0.1:" + (process.env.PORT || 3100);
const local = "127.0.0.1:" + Number(process.env.RED_PORT || 1880);
function connect() {
  const bridge = new WebSocket(origin + "/agent-editor", {
    headers: { Authorization: "Bearer " + process.env.DEVICE_TOKEN },
    ...(remote && process.env.DEVICE_CERT
      ? {
          cert: fs.readFileSync(process.env.DEVICE_CERT),
          key: fs.readFileSync(process.env.DEVICE_KEY),
        }
      : {}),
    maxPayload: 8e6,
    handshakeTimeout: 10000,
  });
  const peers = new Map();
  const reply = (id, obj) => {
    if (bridge.readyState === 1) bridge.send(JSON.stringify({ id, ...obj }));
  };
  bridge.on("error", () => {});
  bridge.on("close", () => {
    for (const p of peers.values()) p.terminate();
    setTimeout(connect, 2000);
  });
  bridge.on("message", async (bytes) => {
    let id;
    try {
      const msg = JSON.parse(bytes);
      id = msg.id;
      if (msg.kind === "close") return peers.get(id)?.close();
      if (msg.kind === "frame") {
        const p = peers.get(id);
        if (p?.readyState === 1) p.send(msg.text);
        else if (p?.readyState === 0) p.once("open", () => p.send(msg.text));
        return;
      }
      const url = new URL(msg.path, "http://" + local);
      if (
        url.host !== local ||
        url.protocol !== "http:" ||
        !url.pathname.startsWith("/editor/")
      )
        throw Error();
      if (msg.kind === "ws") {
        if (url.pathname !== "/editor/comms") throw Error();
        const p = new WebSocket("ws://" + local + url.pathname + url.search);
        peers.set(id, p);
        p.on("message", (data) => reply(id, { text: data.toString() }));
        p.on("close", () => {
          peers.delete(id);
          reply(id, { closed: true });
        });
        p.on("error", () => p.terminate());
        return;
      }
      const res = await fetch(url, {
        method: msg.method,
        headers: msg.headers,
        body: msg.body ? Buffer.from(msg.body, "base64") : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(20000),
      });
      let data = Buffer.from(await res.arrayBuffer());
      if (msg.sidebar && res.ok && url.pathname === "/editor/plugins") {
        data = Buffer.concat([
          data,
          Buffer.from("\n"),
          fs.readFileSync(new URL("./sidebar.html", import.meta.url)),
        ]);
      }
      if (data.length > 12500000) throw Error();
      reply(id, {
        status: res.status,
        type: res.headers.get("content-type"),
        body: data.toString("base64"),
      });
    } catch {
      reply(id, { status: 502, closed: true });
    }
  });
}
process.stdin.on("end", () => process.exit());
process.stdin.resume();
connect();
