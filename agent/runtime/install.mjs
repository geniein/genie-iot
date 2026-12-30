import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
const dir = fileURLToPath(new URL(".", import.meta.url));
const expected = JSON.parse(fs.readFileSync(dir + "package.json")).dependencies[
  "node-red"
];
const manifest = dir + "node_modules/node-red/package.json";
if (!fs.existsSync(manifest)) {
  if (fs.existsSync(dir + "node_modules"))
    throw Error("기존 런타임 디렉터리를 확인하세요. 자동 교체하지 않습니다.");
  execFileSync(
    process.execPath,
    [
      process.env.npm_execpath,
      "ci",
      "--ignore-scripts",
      "--no-fund",
      "--no-audit",
      "--omit=dev",
    ],
    { cwd: dir, stdio: "inherit" },
  );
}
const pkg = JSON.parse(fs.readFileSync(manifest));
if (
  pkg.name !== "node-red" ||
  pkg.version !== expected ||
  !fs.existsSync(dir + "node_modules/node-red/red.js")
)
  throw Error("공식 배포본 경로와 버전을 확인하세요. 자동 교체하지 않습니다.");
console.log("Node-RED " + pkg.version);
