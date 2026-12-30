import fs from "node:fs";
const root = "recordings/m16";
const rows = [];
for (const dir of fs.readdirSync(root).sort()) {
  const base = root + "/" + dir + "/";
  if (!fs.existsSync(base + "result.json")) continue;
  const r = JSON.parse(fs.readFileSync(base + "result.json")),
    m = r.metrics;
  const samples = fs.existsSync(base + "samples.jsonl")
    ? fs
        .readFileSync(base + "samples.jsonl", "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((s) => JSON.parse(s))
    : [];
  const peak = (k) =>
    Math.round(
      samples.reduce((max, x) => Math.max(max, x[k] || 0), 0) / 1048576,
    );
  rows.push([
    r.runId,
    r.passed ? "통과" : "실패",
    r.seconds,
    m.connected + "/" + r.target,
    m.confirmed + "/" + r.batch,
    r.queuedMs ?? "-",
    r.confirmedMs ?? "-",
    m.p95 ?? "-",
    m.p99 ?? "-",
    r.reportsPerSecond ?? "-",
    m.drops,
    m.timeouts,
    peak("server_rss"),
    peak("generator_rss"),
  ]);
}
const labels = [
  "실행 ID",
  "결과",
  "설정 초",
  "연결",
  "적용",
  "등록 ms",
  "적용 ms",
  "p95 ms",
  "p99 ms",
  "보고/초",
  "끊김",
  "시간 초과",
  "서버 MiB",
  "발생기 MiB",
];
const line = (values) => "| " + values.join(" | ") + " |";
const report = [
  "# M16 MQTT 시험 결과",
  "",
  "시간은 밀리초 단위입니다. 적용 시간은 그룹 명령 요청부터 PostgreSQL의 마지막 성공 기록을 확인하기까지 측정했습니다. p95와 p99는 워밍업 후 MQTT 보고 왕복 시간입니다. 메모리는 5초 간격 RSS 표본 중 최댓값입니다.",
  "",
  "" + line(labels),
  line(labels.map(() => "---")),
  ...rows.map((a) =>
    line(["[" + a[0] + "](./" + a[0] + "/result.json)", ...a.slice(1)]),
  ),
  "",
].join("\n");
fs.writeFileSync(root + "/REPORT.md", report);
console.log(report);
