import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import tls from "node:tls";
import { once } from "node:events";
import { tlsFixture } from "./tls-fixture.mjs";
import { connect } from "./storage.mjs";
import { deliver, record, pending, report } from "./dispatch.mjs";

test("M12 미확인 에스컬레이션, 재시도 간격, 해제 중복 차단과 보고서 접근 범위", async (t) => {
  const sql = await connect();
  t.after(() => sql.end());
  await sql.query(`CREATE TEMP TABLE instances(id text,team text,project text,name text);
 CREATE TEMP TABLE monitor_rules(instance text,factory text,line text,equipment text);
 CREATE TEMP TABLE incidents(id text,instance text,opened bigint,acknowledged bigint,resolved bigint,kind text);
 CREATE TEMP TABLE notification_log(incident text,phase text,channel text,due bigint,sent bigint,attempts int default 0,primary key(incident,phase,channel));
 INSERT INTO instances VALUES ('d','A','p','기계');
 INSERT INTO incidents VALUES ('x','d',0,null,null,'offline'),('y','d',0,100,null,'http'),('z','d',0,null,null,'cpu');`);
  const c = [{ id: "ops", team: "A", minimum: "critical", delayMinutes: 1 }];
  assert.equal((await pending(sql, c, 59999)).length, 0);
  const jobs = await pending(sql, c, 60000);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].event.phase, "escalate");
  await record(sql, jobs[0], false, 60000);
  assert.equal((await pending(sql, c, 69999)).length, 0);
  const [retry] = await pending(sql, c, 70000);
  assert.equal(retry.attempts, 1);
  await record(sql, retry, true, 70000);
  assert.equal((await pending(sql, c, 71000)).length, 0);
  await sql.query("UPDATE incidents SET resolved=72000");
  const [recovery] = await pending(sql, c, 73000);
  assert.equal(recovery.event.phase, "resolved");
  await record(sql, recovery, true, 74000);
  assert.equal((await pending(sql, c, 75000)).length, 0);
  await assert.rejects(
    report(
      sql,
      { teams: ["A"], devices: [{ team: "A", app: "p", id: "d" }] },
      { role: "viewer", team: "A", project: "q" },
      { team: "A", ids: ["d"], days: 7 },
    ),
    { code: 403 },
  );
});

test("M12 로컬 SMTP STARTTLS 발송", { timeout: 15000 }, async (t) => {
  const dir = fs.mkdtempSync(".state-test-mail-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  tlsFixture(dir);
  const cert = fs.readFileSync(dir + "/server.pem"),
    key = fs.readFileSync(dir + "/server.key");
  const old = tls.getCACertificates();
  tls.setDefaultCACertificates([
    ...old,
    fs.readFileSync(dir + "/ca.pem", "utf8"),
  ]);
  t.after(() => tls.setDefaultCACertificates(old));
  let mail = "",
    secure = false;
  const server = net.createServer((socket) => {
    socket.write("220 localhost SMTP\r\n");
    function listen(s) {
      let input = "",
        body = false;
      s.on("data", (chunk) => {
        input += chunk.toString();
        while (input.includes("\r\n")) {
          const i = input.indexOf("\r\n"),
            line = input.slice(0, i);
          input = input.slice(i + 2);
          if (body && line !== ".") {
            mail += line + "\n";
            continue;
          }
          body = false;
          if (line.startsWith("EHLO"))
            s.write(
              secure
                ? "250 localhost\r\n"
                : "250-localhost\r\n250 STARTTLS\r\n",
            );
          else if (line === "STARTTLS") {
            s.removeAllListeners("data");
            s.write("220 ready\r\n");
            secure = true;
            listen(
              new tls.TLSSocket(s, {
                isServer: true,
                secureContext: tls.createSecureContext({ key, cert }),
              }),
            );
            return;
          } else if (line === "DATA") {
            body = true;
            s.write("354 send\r\n");
          } else if (line === "QUIT") s.end("221 bye\r\n");
          else s.write("250 OK\r\n");
        }
      });
    }
    listen(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  await deliver(
    {
      type: "email",
      host: "127.0.0.1",
      port: server.address().port,
      from: "flow@example.test",
      to: "ops@example.test",
    },
    {
      phase: "open",
      opened: Date.now(),
      severity: "critical",
      kind: "offline",
    },
  );
  assert.ok(secure);
  assert.match(mail, /To: ops@example.test/i);
});
