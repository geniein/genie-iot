import fs from "node:fs";
import path from "node:path";

export function requirePrivate(file, directory = false) {
  const stat = fs.lstatSync(file);
  if (!(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1)
      || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw Error("설치 소유자와 전용 권한을 확인하세요. " + file);
  }
}

// Copy each locked package separately so nested dev dependencies cannot hitch a ride.
export function stageDependencies(source, folder) {
  const { packages } = JSON.parse(fs.readFileSync(path.join(source, "package-lock.json")));
  const included = [];
  for (const [key, entry] of Object.entries(packages)) {
    if (!key || entry.dev) continue;
    if (!/^(node_modules\/(?:@[\w.-]+\/)?[\w-][\w.-]*\/?)+$/.test(key)
        || key.endsWith("/") || entry.link) throw Error("지원하지 않는 패키지 경로 " + key);
    const dir = path.join(source, key);
    if (entry.optional && !fs.existsSync(dir)) continue;
    if (fs.realpathSync(dir) !== dir) throw Error("패키지 링크 오류 " + key);
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json")));
    if (pkg.version !== entry.version) throw Error("패키지 버전 불일치 " + key);
    fs.cpSync(dir, path.join(folder, key), {
      recursive: true, force: false, errorOnExist: true,
      filter(file) {
        if (path.basename(file) === "node_modules") return false;
        if (fs.lstatSync(file).isSymbolicLink()) throw Error("패키지 내부 링크 오류 " + key);
        return true;
      },
    });
    included.push({path:key, name:pkg.name, version:pkg.version, license:pkg.license || entry.license || null});
  }
  fs.writeFileSync(path.join(folder, "platform-dependencies.json"), JSON.stringify(included,null,2)+"\n");
}
