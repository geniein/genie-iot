import { test } from "node:test";
import assert from "node:assert/strict";
import { Replicas } from "./replica.mjs";
import { docker } from "./env.mjs";
test(
  "M16 synchronous replication, fencing, promotion and rebuild",
  { timeout: 300000 },
  async (t) => {
    const pair = new Replicas();
    t.after(() => pair.close());
    await pair.init();
    pair.query("CREATE TABLE committed (id int primary key)");
    for (let i = 0; i < 10; i++) {
      pair.query("INSERT INTO committed VALUES (" + i + ")");
      const start = performance.now();
      const pending = pair.monitor(t.signal);
      if (i % 2 === 0) docker("kill", pair.primary);
      else docker("network", "disconnect", pair.network, pair.primary);
      await pending;
      assert.equal(
        pair.query(
          "INSERT INTO committed VALUES (" +
            (i + 10) +
            ");SELECT count(*) FROM committed",
        ),
        String((i + 1) * 2),
      );
      const elapsed = Math.round(performance.now() - start);
      t.diagnostic(JSON.stringify({ i, elapsed }));
      assert.ok(elapsed < 30000);
      await pair.join();
    }
  },
);
