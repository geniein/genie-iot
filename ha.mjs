import { fork } from "node:child_process";
const nodes = new Set();
let closing = false;
function spawnNode() {
  if (closing) return;
  const node = fork("./server.mjs", [], {
    detached: true,
    env: { ...process.env, FLOW_STANDBY: "1", FLOW_BROKER_PAIR: "1" },
  });
  nodes.add(node);
  node.on("message", (event) => process.send?.(event));
  node.on("exit", () => {
    nodes.delete(node);
    try {
      process.kill(-node.pid, "SIGTERM");
    } catch {}
    if (!closing) setTimeout(spawnNode, 1500);
  });
}
for (const signal of ["SIGINT", "SIGTERM", "disconnect"])
  process.once(signal, () => {
    closing = true;
    if (process.connected) process.disconnect();
    for (const node of nodes) node.kill();
    setTimeout(() => {
      for (const node of nodes) process.kill(-node.pid, "SIGKILL");
    }, 8000).unref();
  });
spawnNode();
spawnNode();
