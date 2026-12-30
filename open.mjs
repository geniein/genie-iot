import { connect, schema } from "./storage.mjs";
import { execFileSync } from "node:child_process";
const sql = await connect();
const { admin } = (await sql.query("SELECT admin FROM " + schema + ".config"))
  .rows[0];
await sql.end();
const port = Number(process.env.PORT || 3100);
const url = "http://127.0.0.1:" + port + "/";
const response = await fetch(url + "admin-ticket", {
  method: "POST",
  redirect: "error",
  headers: { authorization: "Bearer " + admin },
});
if (!response.ok) throw Error("관리자 접속권 발급 실패");
const { ticket } = await response.json();
execFileSync("open", [
  url +
    (process.argv.includes("--setup") ? "?setup=1" : "") +
    "#ticket=" +
    ticket,
]);
