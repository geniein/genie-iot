import { once } from "node:events";
import path from "node:path";
import { hash } from "./fleet.mjs";
import { connect } from "./storage.mjs";
export async function testAdmin(server, env) {
  const output = String(
    (
      await once(server.stdout, "data", { signal: AbortSignal.timeout(10000) })
    )[0],
  );
  if (output.trim() !== "http://127.0.0.1:" + env.PORT + "/")
    throw Error("Unexpected server startup output");
  const sql = await connect();
  try {
    return (
      await sql.query(
        "SELECT admin FROM flow_" +
          hash(path.resolve(env.STATE)).slice(0, 20) +
          ".config",
      )
    ).rows[0].admin;
  } finally {
    await sql.end();
  }
}
