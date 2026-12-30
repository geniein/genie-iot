const { execFileSync } = require("node:child_process");
const rules = JSON.parse(process.env.TCP_ALLOW);
for (const r of rules)
  if (
    require("node:net").isIPv4(r.ip) !== true ||
    !Number.isInteger(r.port) ||
    r.port < 1 ||
    r.port > 65535
  )
    throw Error("invalid endpoint");
const policy = `table inet fp_policy {
chain outgoing {
 type filter hook output priority 0; policy drop;
 oifname "lo" accept
 ct state established accept
 ${rules.map((r) => "ip daddr " + r.ip + " tcp dport " + r.port + " accept").join("\n")}
}
chain incoming {
 type filter hook input priority 0; policy drop;
 iifname "lo" accept
 ct state established accept
}
}`;
execFileSync("/usr/sbin/nft", ["-f", "-"], { input: policy + "\n" });
console.log("READY");
setInterval(() => {}, 60000);
