import { lab } from "./env.mjs";
import { run } from "./simulate.mjs";
const password = new URL(lab().DATABASE_URL).password;
for (const size of [10, 50, 100, 500, 1000])
  await run(password, [size, 10, size, 1], { ordered: true });
