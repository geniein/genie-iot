import { isIPv4 } from "node:net";
import { createPublicKey, verify, createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import { token, execute } from "./fleet.mjs";
const exec = promisify(execFile);
export function check(ok, message, code = 400) {
  if (!ok) throw Object.assign(Error(message), { code });
}
export function log(db, d, event, actor = "시스템") {
  db.audit.unshift({
    team: d.team,
    app: d.app,
    name: d.name,
    event,
    actor,
    time: Date.now(),
  });
}
const terminal = (c) => ["done", "cancelled"].includes(c.status);
const day = 86400000;
const newer = (a, b) =>
  typeof b === "string" && a.localeCompare(b, "en", { numeric: true }) > 0;
export function policy(p) {
  check(
    ["isolated", "bridge", "restricted"].includes(p?.mode),
    "네트워크 모드를 선택하세요.",
  );
  if (p.mode !== "restricted") return { mode: p.mode, rules: [] };
  check(
    Array.isArray(p.rules) && p.rules.length && p.rules.length <= 32,
    "TCP 대상은 1~32개로 지정하세요.",
  );
  const rules = p.rules.map(({ ip, port }) => {
    check(
      typeof ip === "string" &&
        isIPv4(ip) &&
        !/^((0|127)\.|169\.254\.)/.test(ip) &&
        Number(ip.split(".")[0]) < 224 &&
        Number.isInteger(port) &&
        port > 0 &&
        port <= 65535,
      "허용할 IPv4 주소와 TCP 포트를 확인하세요.",
    );
    return { ip, port };
  });
  check(
    new Set(rules.map((r) => r.ip + ":" + r.port)).size === rules.length,
    "같은 IP와 포트가 중복되었습니다.",
  );
  return { mode: p.mode, rules };
}
function manifest(input) {
  const bytes = Buffer.from(input.envelope?.payload || "", "base64");
  check(
    process.env.RELEASE_PUBLIC_KEY ||
      (typeof input.publicKey === "string" &&
        input.publicKey.trim().startsWith("-----BEGIN PUBLIC KEY-----")),
    "서버에 공개키를 설정하거나 공개키 PEM을 입력하세요.",
  );
  const key = createPublicKey(
    process.env.RELEASE_PUBLIC_KEY
      ? fs.readFileSync(process.env.RELEASE_PUBLIC_KEY)
      : input.publicKey,
  );
  check(
    key.asymmetricKeyType === "ed25519" &&
      verify(
        null,
        bytes,
        key,
        Buffer.from(input.envelope?.signature || "", "base64"),
      ),
    "서명 검증 실패",
  );
  const m = JSON.parse(bytes);
  check(
    m.component === "flow-agent" &&
      m.format === 1 &&
      ["darwin", "linux", "win32"].includes(m.platform) &&
      ["x64", "arm64"].includes(m.arch) &&
      typeof m.version === "string" &&
      /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(m.version) &&
      /^[a-f0-9]{64}$/.test(m.sha256) &&
      Number.isSafeInteger(m.size) &&
      m.size > 0 &&
      m.size <= 134217728 &&
      Number.isSafeInteger(m.expires) &&
      m.expires > Date.now(),
    "릴리스 정보 또는 만료일을 확인하세요.",
  );
  const { version, platform, arch, sha256, size, expires } = m;
  return {
    version,
    platform,
    arch,
    sha256,
    size,
    expires,
    keyId: createHash("sha256")
      .update(key.export({ type: "spki", format: "der" }))
      .digest("hex"),
  };
}
export async function operation(db, user, body, reports) {
  check(user.role === "admin", "관리자 전용입니다.", 403);
  const { action, team, id } = body;
  check(db.teams.includes(team), "팀을 확인하세요.");
  const name = String(body.name || "")
    .trim()
    .slice(0, 64);
  const base = {
    team,
    id: token(),
    name,
    created: Date.now(),
    actor: user.name,
  };
  const item = db.catalog.find((x) => x.team === team && x.id === id);
  const record = (row, event) => log(db, row, event, user.name);
  if (action === "release" || action === "stack") {
    let row;
    if (action === "release") {
      const m = manifest(body);
      check(
        !db.catalog.some(
          (x) =>
            x.team === team &&
            x.kind === "release" &&
            x.version === m.version &&
            x.arch === m.arch &&
            x.platform === m.platform &&
            !x.revoked,
        ),
        "이미 등록된 버전입니다.",
        409,
      );
      row = {
        ...base,
        ...m,
        name: name || m.version,
        kind: action,
        channel: body.channel === "beta" ? "beta" : "stable",
        approved: false,
      };
    } else {
      check(
        /^flow-platform-runtime:[a-zA-Z0-9_.-]{1,64}$/.test(body.tag),
        "로컬 flow-platform-runtime 태그가 필요합니다.",
      );
      let info;
      try {
        info = JSON.parse(
          (
            await exec("docker", ["image", "inspect", body.tag], {
              timeout: 6000,
            })
          ).stdout,
        )[0];
      } catch {
        check(false, "로컬 이미지를 찾을 수 없습니다.");
      }
      check(
        info.Config.Entrypoint?.join(" ") === "node /app/runtime-entry.cjs",
        "호환되지 않는 런타임입니다.",
      );
      const versions = JSON.parse(
        (
          await exec(
            "docker",
            [
              "run",
              "--rm",
              "--pull=never",
              "--network",
              "none",
              "--user",
              "1000:1000",
              "--cap-drop",
              "ALL",
              "--memory",
              "128m",
              "--read-only",
              "--security-opt",
              "no-new-privileges",
              "--pids-limit",
              "32",
              "--entrypoint",
              "node",
              info.Id,
              "-e",
              "console.log(JSON.stringify([process.version,require('node-red/package.json').version]))",
            ],
            { timeout: 10000 },
          )
        ).stdout,
      );
      check(
        Array.isArray(versions) &&
          versions.length === 2 &&
          versions.every(
            (v) => typeof v === "string" && /^v?\d+\.\d+\.\d+$/.test(v),
          ),
        "버전을 확인할 수 없습니다.",
      );
      row = {
        ...base,
        nodeVersion: versions[0],
        redVersion: versions[1],
        name: name || body.tag,
        kind: action,
        tag: body.tag,
        digest: info.Id,
        arch: info.Architecture,
      };
    }
    db.catalog.unshift(row);
    record(row, action === "stack" ? "런타임 스택 등록" : "서명된 릴리스 등록");
    return { id: row.id };
  }
  if (["approve", "revoke"].includes(action)) {
    check(
      item && ["stack", "release"].includes(item.kind) && !item.revoked,
      "활성 항목이 없습니다.",
    );
    if (action === "approve") item.approved = true;
    else item.revoked = Date.now();
    record(item, action === "approve" ? "릴리스 승인" : "카탈로그 사용 중지");
    return { ok: true };
  }
  if (action === "runtime") {
    const d = db.devices.find((t) => t.team === team && t.id === id),
      r = reports.get(id);
    check(
      d &&
        d.generation === body.expected &&
        !d.editorHash &&
        !d.migration?.active &&
        r?.policyCapable &&
        Date.now() - r.seen < 8000,
      "현재 Agent 연결과 편집 상태를 확인하세요.",
      409,
    );
    check(
      !d.upgrade || d.upgrade.result || d.upgrade.expires < Date.now(),
      "Agent 업데이트 진행 중",
      409,
    );
    const stack = db.catalog.find(
      (x) =>
        x.kind === "stack" &&
        x.team === team &&
        x.id === body.stack &&
        !x.revoked,
    );
    check(!body.stack || stack, "스택을 확인하세요.");
    const network = policy(body.network);
    check(
      network.mode !== "bridge" || process.env.FLOW_DENY_BRIDGE !== "1",
      "서버 정책에서 외부 전체 연결을 금지합니다.",
      403,
    );
    const config = {
      network,
      stack: stack?.id || null,
      digest: stack?.digest || null,
    };
    if (body.size !== undefined) {
      check(
        r.managerCapable && ["small", "medium", "large"].includes(body.size),
        "Agent 지원 여부와 리소스 사양을 확인하세요.",
      );
      config.size = body.size;
    }
    if (r.runtimeDriver === "docker") {
      check(r.applied === d.generation, "이전 작업이 진행 중입니다.", 409);
      Object.assign(d, config);
    } else {
      check(
        d.hostKey &&
          d.running &&
          r.status === "실행 중" &&
          !r.failure &&
          r.applied === d.generation &&
          body.migrate === true,
        "실행 중인 로컬 프로세스만 이관할 수 있습니다.",
      );
      check(
        ["", "random"].includes(d.versions.at(-1)?.profile || ""),
        "지원되지 않는 패키지입니다.",
      );
      d.migration = {
        active: true,
        phase: "stopping",
        started: Date.now(),
        key: token(),
        config,
      };
      d.running = false;
    }
    d.generation++;
    record(
      d,
      d.migration?.active
        ? "Docker 이관 요청"
        : "런타임 변경 · " + network.mode + " · " + (stack?.name || "기본"),
    );
    return { ok: true };
  }
  if (action === "campaign") {
    const { start, duration, batch, interval, app, group } = body;
    check(
      item?.kind === "release" &&
        item.approved &&
        !item.revoked &&
        item.expires > Math.max(Date.now(), start),
      "승인된 유효 릴리스가 필요합니다.",
    );
    check(
      Number.isSafeInteger(start) &&
        start > Date.now() - 60000 &&
        Number.isInteger(duration) &&
        duration >= 1 &&
        duration <= 1440 &&
        Number.isInteger(batch) &&
        batch >= 1 &&
        batch <= 100 &&
        Number.isInteger(interval) &&
        interval >= 0 &&
        interval <= 1440,
      "시작 시각, 유지보수 시간과 단계 설정을 확인하세요.",
    );
    const devices = db.devices.filter(
      (d) =>
        d.team === team &&
        d.app === app &&
        d.group === group &&
        !d.hostKey &&
        !d.disabled &&
        !d.pendingApproval,
    );
    const targets = devices
      .filter((d) => {
        const r = reports.get(d.id);
        return (
          r?.managedUpdates &&
          r.targetPlatform === item.platform &&
          r.targetArch === item.arch &&
          newer(item.version, r.agent)
        );
      })
      .map((d) => ({ id: d.id, name: d.name }));
    check(
      targets.length &&
        JSON.stringify(targets.map((x) => x.id)) === JSON.stringify(body.ids),
      "호환 대상 목록이 변경됐거나 비어 있습니다.",
      409,
    );
    check(
      !db.campaigns.some(
        (c) => !terminal(c) && c.targets.some((t) => body.ids.includes(t.id)),
      ),
      "진행 중인 캠페인과 대상이 겹칩니다.",
      409,
    );
    const campaign = {
      ...base,
      name: name || group + " · " + item.version,
      app,
      group,
      release: id,
      version: item.version,
      targets,
      start,
      duration,
      batch,
      interval,
      status: "scheduled",
      wave: 0,
    };
    db.campaigns.unshift(campaign);
    record(campaign, "업데이트 캠페인 예약");
    return { id: campaign.id };
  }
  const c = db.campaigns.find((x) => x.team === team && x.id === id);
  check(
    c && !terminal(c) && ["pause", "resume", "cancel"].includes(action),
    "진행 중인 캠페인을 선택하세요.",
  );
  if (action === "resume") {
    check(["paused", "blocked"].includes(c.status), "중지 상태가 아닙니다.");
    for (const t of c.targets) {
      delete t.verifySince;
      if (t.error) {
        delete t.error;
        delete t.job;
      }
    }
    delete c.reason;
    c.status = "scheduled";
  } else c.status = action === "pause" ? "paused" : "cancelled";
  record(c, "업데이트 캠페인 " + action);
  return { ok: true };
}
export function advance(db, reports, now = Date.now()) {
  let changed = false;
  const devices = new Map(db.devices.map((d) => [d.id, d]));
  for (const c of db.campaigns) {
    if (
      terminal(c) ||
      ["paused", "blocked"].includes(c.status) ||
      now < c.start
    )
      continue;
    const item = db.catalog.find((x) => x.id === c.release);
    const halt = (reason) => {
      c.status = "blocked";
      c.reason = reason;
      log(db, c, "캠페인 중단 · " + reason);
      changed = true;
    };
    if (!item?.approved || item.revoked || item.expires <= now) {
      halt("릴리스 만료 또는 철회");
      continue;
    }
    let pending = false,
      failed = false;
    for (const t of c.targets.filter((x) => x.job && !x.done)) {
      const d = devices.get(t.id),
        j = d?.upgrade,
        r = reports.get(t.id);
      if (
        !j ||
        j.id !== t.job ||
        (!j.result && j.expires <= now) ||
        (j.result && j.result !== "success")
      ) {
        t.error = j?.result || "만료 또는 대상 변경";
        failed = true;
      } else if (
        j.result === "success" &&
        r?.agent === c.version &&
        now - r.seen < 8000 &&
        !r.failure &&
        !r.stateError &&
        r.applied === d.generation &&
        (!d.running || r.status === "실행 중") &&
        (!r.probeCode || (r.probeCode >= 200 && r.probeCode < 300))
      ) {
        delete t.verifySince;
        t.done = now;
        c.next = now + c.interval * 60000;
        changed = true;
      } else {
        if (j.result === "success") {
          if (t.verifySince == null) {
            t.verifySince = now;
            changed = true;
          } else if (now - t.verifySince >= 300000) {
            halt(t.name + " · 교체 후 5분간 정상 상태 미확인 · 장치 확인 후 재개하세요.");
            break;
          }
        }
        pending = true;
      }
    }
    if (c.status === "blocked") continue;
    if (failed) {
      halt("업데이트 실패 또는 만료");
      continue;
    }
    if (pending) continue;
    const todo = c.targets.filter((t) => !t.done);
    if (!todo.length) {
      c.status = "done";
      c.completed = now;
      log(db, c, "캠페인 완료");
      changed = true;
      continue;
    }
    if (now < c.next) continue;
    const end =
      c.start + Math.floor((now - c.start) / day) * day + c.duration * 60000;
    if (now >= end) continue;
    if (
      c.targets.some((t) => {
        if (!t.done) return false;
        const r = reports.get(t.id),
          d = devices.get(t.id);
        return (
          !d ||
          r?.agent !== c.version ||
          now - r.seen >= 8000 ||
          r.failure ||
          r.stateError ||
          r.applied !== d.generation ||
          (d.running && r.status !== "실행 중") ||
          (r.probeCode && (r.probeCode < 200 || r.probeCode >= 300))
        );
      })
    ) {
      halt("이전 회차 장치의 정상 상태를 확인하세요.");
      continue;
    }
    const group = todo.slice(0, c.targets.some((t) => t.done) ? c.batch : 1);
    const ready = group.every((t) => {
      const d = devices.get(t.id),
        r = reports.get(t.id);
      return (
        d &&
        (t.expectedGeneration === undefined ||
          (d.generation === t.expectedGeneration &&
            r?.applied === d.generation &&
            !d.disabled && !d.deployLocked && !d.pendingApproval &&
            !d.editorHash && !d.transfer && !d.migration?.active &&
            !d.runtimeChange?.pending && !r.failure && !r.stateError)) &&
        d.team === c.team &&
        d.app === c.app &&
        d.group === c.group &&
        r?.targetPlatform === item.platform &&
        r.targetArch === item.arch &&
        now - r.seen < 8000
      );
    });
    if (!ready) {
      halt("대상 정보 변경 또는 오프라인");
      continue;
    }
    try {
      const requests = group.map((t) => {
        const d = devices.get(t.id),
          shadow = { ...d };
        execute(
          { ...db, devices: [shadow], audit: [] },
          { role: "admin", name: c.actor },
          "/agent-update",
          { id: t.id, version: c.version, expected: d.generation },
          reports,
        );
        return {
          ...shadow.upgrade,
          sha256: item.sha256,
          expires: Math.min(end, item.expires, now + 3600000),
        };
      });
      c.wave++;
      c.status = "running";
      group.forEach((t, i) => {
        const d = devices.get(t.id);
        d.upgrade = requests[i];
        t.job = d.upgrade.id;
        t.wave = c.wave;
      });
      log(db, c, "캠페인 " + c.wave + "차 · " + group.length + "대");
      changed = true;
    } catch (e) {
      halt(e.message);
    }
  }
  return changed;
}
