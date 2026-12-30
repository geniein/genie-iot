import http from "node:http";
import fs from "node:fs";
let prev;
function vm() {
  const fields = fs
    .readFileSync("/proc/stat", "utf8")
    .split("\n")[0]
    .split(/\s+/)
    .slice(1, 9)
    .map(Number);
  const total = fields.reduce((a, b) => a + b, 0),
    idle = fields[3] + fields[4];
  const usage =
    prev && total > prev.total
      ? 100 * (1 - (idle - prev.idle) / (total - prev.total))
      : 0;
  prev = { total, idle };
  const mem = fs.readFileSync("/proc/meminfo", "utf8");
  const value = (k) =>
    Number(mem.match(new RegExp(k + ":\\s+(\\d+)"))[1]) * 1024;
  const disk = fs.statfsSync("/");
  return (
    "m16_vm_memory " +
    (value("MemTotal") - value("MemAvailable")) +
    "\nm16_vm_cpu " +
    usage +
    "\nm16_vm_disk_free " +
    disk.bavail * disk.bsize +
    "\n"
  );
}
http
  .createServer((req, res) => {
    res.setHeader("Content-Type", "text/plain; version=0.0.4");
    const file = "/metrics/current";
    res.write(vm());
    if (!fs.existsSync(file) || Date.now() - fs.statSync(file).mtimeMs > 20000)
      return res.end("m16_running 0\n");
    res.end(fs.readFileSync(file));
  })
  .listen(9016);
