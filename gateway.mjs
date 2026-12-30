import {allowed} from "./governance.mjs";
import { clientTLS, permits,followLeaf } from "./identity.mjs";
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import { WebSocketServer } from "ws";
import { hash, token } from "./fleet.mjs";
import { identify } from "./auth.mjs";
export function gateway(store, port, onDeploy, onSidebar) {
  const plugin = fs.readFileSync(
    new URL("./agent/sidebar.html", import.meta.url),
    "utf8",
  );
  const agents = new Map(),
    tickets = new Map(),
    sessions = new Map();
  const fromAgent = new WebSocketServer({
    noServer: true,
    maxPayload: 18000000,
  });
  const browser = new WebSocketServer({ noServer: true, maxPayload: 2000000 });
  const host = "127.0.0.1:" + (port + 200);
  const allowed = (s) => {
    if (!s || s.until < Date.now()) return false;
    const user = identify(store.db, s.auth);
    const d = store.db.devices.find((x) => x.id === s.id);
    return (
      !!user &&
      !!d?.editorHash &&
      !d.disabled &&
      (!d.identity || d.identity.expires > Date.now()) &&
      d.editorHash === s.editorHash &&
      d.key === s.key &&
      (user.role === "admin" ||
        (user.role === "operator" && allowed(store.db,user,"/editor-ticket") &&
          !d.hostKey &&
          user.team === d.team &&
          (!user.project || user.project === d.app)))
    );
  };
  function ticket(id, auth) {
    const d = store.db.devices.find((x) => x.id === id);
    const s = {
      id,
      auth,
      key: d?.key,
      editorHash: d?.editorHash,
      until: Date.now() + 30000,
    };
    if (!allowed(s))
      throw Object.assign(Error("편집기 권한이 없습니다."), { code: 403 });
    if (!agents.has(id))
      throw Object.assign(Error("편집기 연결을 기다리는 중입니다."), {
        code: 409,
      });
    const key = token();
    tickets.set(key, s);
    return { url: "http://" + host + "/open/" + key };
  }
  function accept(req, socket, head) {
    const key = hash(req.headers.authorization?.replace(/^Bearer /, "") || "");
    const d = store.db.devices.find((x) => x.key === key && x.editorHash);
    if (req.url !== "/agent-editor" || !permits(d, socket))
      return socket.destroy();
    fromAgent.handleUpgrade(req, socket, head, (ws) => {
      const a = { ws, socket, key, tasks: new Map(), editorHash: d.editorHash };
      agents.get(d.id)?.ws.terminate();
      agents.set(d.id, a);
      ws.on("error", () => ws.terminate());
      ws.on("close", () => {
        if (agents.get(d.id) === a) agents.delete(d.id);
        for (const t of a.tasks.values()) t.abort();
      });
      ws.on("message", (bytes) => {
        try {
          const msg = JSON.parse(bytes);
          const t = a.tasks.get(msg.id);
          if (!t) return;
          if (!allowed(t.s)) return t.abort();
          t.receive(msg);
        } catch {
          ws.terminate();
        }
      });
    });
  }
  function session(req) {
    if (req.headers.host !== host || !req.url.startsWith("/editor/")) return;
    const s = sessions.get(
      req.headers.cookie?.match(/(?:^|; )fp_editor=([a-f0-9]+)/)?.[1],
    );
    if (allowed(s) && agents.has(s.id)) return s;
  }
  const web = http.createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    if (req.headers.host === host && req.url.startsWith("/open/")) {
      const k = req.url.slice(6),
        s = tickets.get(k);
      tickets.delete(k);
      if (allowed(s)) {
        const key = token();
        sessions.set(key, {
          ...s,
          panel: token(),
          until: Date.now() + 1800000,
        });
        res.writeHead(303, {
          "Set-Cookie":
            "fp_editor=" +
            key +
            "; Path=/editor; HttpOnly; SameSite=Strict; Max-Age=1800",
          Location: "/editor/",
        });
        return res.end();
      }
    }
    const s = session(req);
    if (!s || (req.headers.origin && req.headers.origin !== "http://" + host)) {
      res.writeHead(403);
      return res.end("Session unavailable");
    }
    const a = agents.get(s.id),
      id = token();
    try {
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 4000000) {
          res.writeHead(413);
          return res.end();
        }
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      const panel = req.url === "/editor/flow-platform";
      const plugins =
        req.method === "GET" &&
        req.url.split("?")[0] === "/editor/plugins" &&
        req.headers.accept?.includes("text/html");
      if (
        panel &&
        (req.method !== "POST" ||
          req.headers.origin !== "http://" + host ||
          req.headers["x-flow-session"] !== s.panel ||
          !req.headers.authorization?.startsWith("Bearer "))
      ) {
        res.writeHead(403);
        return res.end();
      }
      const deployment =
        req.method === "POST" &&
        req.url.split("?")[0].replace(/\/$/, "") === "/editor/flows" &&
        req.headers["node-red-deployment-type"] !== "reload";
      const headers = {};
      for (const k of [
        "authorization",
        "content-type",
        "accept",
        "node-red-api-version",
        "node-red-deployment-type",
        "node-red-version",
        "accept-language",
      ])
        if (req.headers[k]) headers[k] = req.headers[k];
      const abort = () => {
        a.tasks.delete(id);
        if (!res.writableEnded) {
          res.writeHead(502);
          res.end();
        }
      };
      const timer = setTimeout(abort, 25000);
      res.on("close", () => {
        clearTimeout(timer);
        a.tasks.delete(id);
      });
      a.tasks.set(id, {
        s,
        abort,
        receive: (m) => {
          a.tasks.delete(id);
          clearTimeout(timer);
          if (panel) {
            const reply = (status, data) => {
              if (res.destroyed) return;
              res.writeHead(status, { "Content-Type": "application/json" });
              res.end(JSON.stringify(data));
            };
            if (m.status !== 200)
              return reply(403, { error: "편집기 로그인이 필요합니다." });
            const valid = () => session(req) === s && agents.get(s.id) === a;
            let input;
            try {
              input = JSON.parse(body.toString());
              if (!input?.action) throw Error();
            } catch {
              return reply(400, { error: "요청을 확인하세요." });
            }
            onSidebar(s, input, valid)
              .then((result) => reply(200, result))
              .catch((e) =>
                reply(Number.isInteger(e.code) ? e.code : 500, {
                  error: Number.isInteger(e.code)
                    ? e.message
                    : "처리할 수 없습니다.",
                }),
              );
            return;
          }
          if (deployment && (m.status === 200 || m.status === 204))
            onDeploy(s, body);
          res.writeHead(m.status, {
            "Content-Type": m.type || "application/octet-stream",
          });
          const data = Buffer.from(m.body || "", "base64");
          if (plugins && m.status === 200 && allowed(s)) {
            const html = data.toString();
            return res.end(
              (html.includes("<!-- --- [red-plugin:flow-platform] --- -->")
                ? html
                : html + "\n" + plugin
              ).replaceAll("__FP_SESSION__", s.panel),
            );
          }
          res.end(data);
        },
      });
      a.ws.send(
        JSON.stringify({
          id,
          path: panel ? "/editor/flows/state" : req.url,
          method: panel ? "GET" : req.method,
          headers: panel
            ? {
                authorization: headers.authorization,
                accept: "application/json",
              }
            : headers,
          // The gateway supplies the current sidebar even to older Agents.
          body: panel ? "" : body.toString("base64"),
        }),
      );
    } catch {
      res.destroy();
    }
  });
  web.on("upgrade", (req, socket, head) => {
    const s = session(req);
    if (
      !s ||
      req.headers.origin !== "http://" + host ||
      req.url.split("?")[0] !== "/editor/comms"
    )
      return socket.destroy();
    const a = agents.get(s.id);
    browser.handleUpgrade(req, socket, head, (p) => {
      const id = token(),
        emit = (obj) => {
          if (a.ws.readyState === 1) a.ws.send(JSON.stringify({ id, ...obj }));
        };
      a.tasks.set(id, {
        s,
        abort: () => p.terminate(),
        receive: (m) => (m.closed ? p.close() : p.send(m.text)),
      });
      p.on("error", () => p.terminate());
      p.on("close", () => {
        a.tasks.delete(id);
        emit({ kind: "close" });
      });
      p.on("message", (data) => {
        if (allowed(s)) emit({ kind: "frame", text: data.toString() });
        else p.terminate();
      });
      emit({ kind: "ws", path: req.url });
    });
  });
  web.listen(port + 200, "127.0.0.1");
  let external;
  if (process.env.MQTT_CERT) {
    external = https.createServer(
      {
        ...clientTLS(),
        cert: fs.readFileSync(process.env.MQTT_CERT),
        key: fs.readFileSync(process.env.MQTT_KEY),
      },
      async (req, res) => {
        if (
          req.url === "/runtime-data" ||
          req.url === "/runtime-package" ||
          req.url === "/runtime-release" ||
          req.url === "/runtime-bootstrap" ||
          req.url === "/runtime-uns" ||
          req.url === "/software-sync"
        )
          return store.runtimeData(req, res);
        res.setHeader("Cache-Control", "no-store");
        if (
          !process.env.FLOW_PKI_DIR ||
          req.method !== "POST" ||
          req.url !== "/enroll"
        ) {
          res.writeHead(404);
          return res.end();
        }
        try {
          let body = "";
          for await (const chunk of req) {
            body += chunk;
            if (body.length > 4096) throw Error();
          }
          const value = await store.enroll(
            req.headers.authorization?.replace(/^Bearer /, ""),
            JSON.parse(body),
            req.socket,
          );
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(value));
        } catch {
          res.writeHead(401);
          res.end();
        }
      },
    );
    external.on("upgrade", accept);
    followLeaf(external);
    external.listen(
      Number(process.env.EDITOR_TLS_PORT || 9443),
      process.env.MQTT_BIND || "127.0.0.1",
    );
  }
  const timer = setInterval(() => {
    for (const [id, a] of agents) {
      const d = store.db.devices.find((x) => x.id === id);
      if (
        !permits(d, a.socket) ||
        !d?.editorHash ||
        d.key !== a.key ||
        d.editorHash !== a.editorHash
      )
        a.ws.terminate();
      for (const t of a.tasks.values()) if (!allowed(t.s)) t.abort();
    }
    for (const map of [tickets, sessions])
      for (const [k, s] of map) if (!allowed(s)) map.delete(k);
  }, 1000);
  return {
    accept,
    ticket,
    close() {
      clearInterval(timer);
      web.close();
      external?.close();
      for (const a of agents.values()) a.ws.terminate();
    },
  };
}
