import { execute } from "./fleet.mjs";
import { control, advanceQueue } from "./command-queue.mjs";
process.once("disconnect", () => process.exit());
process.on("message", ({ id, db, reports, route, user, input, now }) => {
  if (!id) return;
  try {
    let result;
    if (route === "/queue") result = control(db, user, input);
    else if (route === "/command")
      result = execute(db, user, route, input, reports);
    else if (route === "tick") advanceQueue(db, reports, now);
    else throw Error("route");
    process.send({
      id,
      result,
      audit: db.audit,
      devices: db.devices.map((d) => ({
        id: d.id,
        generation: d.generation,
        versions: d.versions,
        running: d.running,
        commands: d.commands,
      })),
    });
  } catch (e) {
    process.send({
      id,
      error: e.message,
      code: Number.isInteger(e.code) ? e.code : 500,
    });
  }
});
process.send({ ready: true });
import http from "node:http";
import net from "node:net";
function serve(socket, port) {
  const api = http.createServer((req, res) => {
    const inner = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: req.url,
        method: req.method,
        headers: { ...req.headers, "x-flow-node": String(process.pid) },
      },
      (up) => {
        res.writeHead(up.statusCode, {
          ...up.headers,
          "x-flow-api": String(process.pid),
        });
        up.pipe(res);
        up.on("error", () => res.destroy());
      },
    );
    inner.on("error", () => {
      if (!res.headersSent) res.writeHead(503);
      res.end();
    });
    req.on("aborted", () => inner.destroy());
    req.pipe(inner);
  });
  api.on("upgrade", (req, stream, head) => {
    const inner = net.connect(port, "127.0.0.1", () => {
      inner.write(
        req.method +
          " " +
          req.url +
          " HTTP/1.1\r\n" +
          Object.entries(req.headers)
            .map(([k, v]) => k + ": " + v)
            .join("\r\n") +
          "\r\n\r\n",
      );
      inner.write(head);
      stream.pipe(inner).pipe(stream);
    });
    inner.on("error", () => stream.destroy());
    stream.on("error", () => inner.destroy());
  });
  socket.on("error", () => socket.destroy());
  api.emit("connection", socket);
  socket.resume();
}
process.on("message", (message, socket) => {
  if (message.http) serve(socket, message.http);
});
