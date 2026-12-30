import { inventory, maintain } from "./repository.mjs";
import { matchesGroup, sameTargets } from "./device-groups.mjs";
import { sweep } from "./agent/delivery.mjs";
let nextSweep = 0;
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  verifyPackage,
  verifyRelease,
  verifyChunk,
  digest,
} from "./agent/software-package.mjs";
const live = new Map();
const check = (ok, message = "잘못된 요청", code = 409) => {
  if (!ok) throw Object.assign(Error(message), { code });
};
const file = (id) =>
  path.resolve(process.env.STATE || ".state", "software", id);
const online = (id) => live.get(id)?.at > Date.now() - 45000;
const audit = (db, team, actor, name, event) =>
  db.audit.unshift({
    team,
    actor,
    name,
    event,
    time: Date.now(),
    app: "Software",
  });
export function command(db, user, p) {
  check(user.role === "admin", "관리자 전용", 403);
  const { action, team } = p;
  const actor = user.id || "bootstrap";
  const rows = db.catalog.filter((x) => x.team === team);
  const packages = rows.filter((x) => x.kind === "software");
  const plans = rows.filter((x) => x.kind === "software-plan");
  const devices = db.devices.filter(
    (d) => d.team === team && !d.disabled && !d.pendingApproval,
  );
  check(db.teams.includes(team), "팀을 확인하세요.");
  const view = inventory(rows, packages, plans);
  if (
    [
      "policy",
      "pin",
      "unpin",
      "archive",
      "restore-package",
      "purge",
      "archive-old",
    ].includes(action)
  )
    return maintain(db, user, p, view);
  if (action === "list")
    return {
      packages: view.entries,
      policy: view.policy,
      rules: rows.filter((x) => x.kind === "device-group"),
      plans,
      agents: devices.map((d) => ({
        id: d.id,
        ...(online(d.id) ? live.get(d.id) : {}),
      })),
    };
  let pkg = packages.find((x) => x.id === p.id);
  if (["upload", "part", "resume"].includes(action)) {
    const large = p.bundle?.manifest?.format === "flow-release-v2";
    check(large || action === "upload");
    let approval;

    check(process.env.FLOW_SOFTWARE_PUBLIC_KEY, "서버 공개 키 미설정");
    let bytes;
    try {
      if (large)
        approval = verifyRelease(
          p.bundle,
          fs.readFileSync(process.env.FLOW_SOFTWARE_PUBLIC_KEY),
        );
      else
        bytes = verifyPackage(
          p.bundle,
          fs.readFileSync(process.env.FLOW_SOFTWARE_PUBLIC_KEY),
        );
    } catch {
      check(false, "서명, 공개 키 또는 파일 형식을 확인하세요.");
    }
    const { manifest: m, signature } = p.bundle;
    check(
      !view.policy.quota ||
        view.policy.used + m.size <= view.policy.quota * 1048576,
      "팀 저장소 용량 한도를 초과합니다.",
    );
    check(
      !packages.some(
        (x) =>
          x.app === m.app &&
          x.version === m.version &&
          x.arch === m.arch &&
          (x.platform || "linux") === (m.platform || "linux"),
      ),
      "동일 버전이 있습니다.",
    );
    const id = randomUUID();
    fs.mkdirSync(path.dirname(file(id)), { recursive: true });
    if (large) {
      const stage = file(
        "upload-" + digest(JSON.stringify([team, actor, approval])),
      );
      fs.mkdirSync(stage, { recursive: true, mode: 0o700 });
      if (Date.now() > nextSweep) {
        nextSweep = Date.now() + 3600000;
        sweep(
          path.dirname(stage),
          new Set([path.basename(stage)]),
          /^upload-[a-f0-9]{64}$/,
        );
      }
      const part = (i) => path.join(stage, String(i));
      if (action === "part") {
        check(typeof p.data === "string" && p.data.length < 5600000);
        const data = Buffer.from(p.data, "base64");
        try {
          verifyChunk(m, p.index, data);
        } catch {
          check(false, "파일이 서명 정보와 다릅니다.");
        }
        const tmp = path.join(stage, id);
        fs.writeFileSync(tmp, data, { flag: "wx", mode: 0o600, flush: true });
        fs.renameSync(tmp, part(p.index));
        return { index: p.index };
      }
      const missing = m.chunks
        .map((_, i) => i)
        .filter((i) => !fs.existsSync(part(i)));
      if (action === "resume") return { missing };
      check(!missing.length, "미전송 조각이 있습니다.");
      fs.writeFileSync(path.join(stage, "manifest.json"), JSON.stringify(m), {
        mode: 0o600,
      });
      fs.renameSync(stage, file(id));
    } else fs.writeFileSync(file(id), bytes, { flag: "wx", mode: 0o600 });
    pkg = {
      id,
      team,
      kind: "software",
      app: m.app,
      version: m.version,
      arch: m.arch,
      runtime: m.runtime,
      signature,
      approval,
      platform: m.platform || "linux",
      size: m.size,
      payload: JSON.stringify(
        large ? { ...m, files: undefined, chunks: undefined } : m,
      ),
      uploader: actor,
      actor: user.name,
      created: Date.now(),
    };
    db.catalog.unshift(pkg);
  } else if (action === "approve") {
    check(
      pkg && !pkg.archived && !pkg.approved && actor !== pkg.uploader,
      "등록자와 다른 관리자가 승인해야 합니다.",
      403,
    );
    pkg.approved = actor;
    pkg.approver = user.name;
  } else if (action === "deploy") {
    check(pkg?.approved && !pkg.archived, "승인된 버전을 선택하세요.");
    const rule = rows.find(
      (x) => x.kind === "device-group" && x.id === p.dynamic,
    );
    const targets = devices.filter((d) =>
      p.dynamic
        ? matchesGroup(d, rule)
        : p.group
          ? d.group === p.group
          : d.id === p.device,
    );
    if (p.dynamic || p.targets)
      check(
        sameTargets(targets, p.targets),
        "배포 대상이 변경되었습니다. 다시 확인하세요.",
      );
    check(targets.length, "배포 대상 없음");
    const batch = randomUUID();
    for (const [index, d] of targets.entries()) {
      check(
        canInstall(d.id,pkg),
        d.name + " 장치 연결, 아키텍처 및 허용 정책 확인 필요",
      );
      let plan = plans.find((x) => x.device === d.id && x.app === pkg.app);
      if (!plan) {
        check(
          plans.filter((x) => x.device === d.id).length < 8,
          "장치당 8개 제한",
        );
        plan = {
          kind: "software-plan",
          team,
          device: d.id,
          app: pkg.app,
          id: randomUUID(),
        };
        db.catalog.push(plan);
      }
      Object.assign(plan, {
        paused: false,
        target: pkg.id,
        batch,
        pilot: index === 0,
        waiting: index > 0,
        remove: false,
        running: true,
        revision: randomUUID(),
        status: "pending",
      });
    }
  } else {
    const plan = plans.find((x) => x.id === p.id);
    if (
      ["pause-transfer", "resume-transfer", "cancel-transfer"].includes(action)
    ) {
      check(
        plan &&
          plan.revision === p.revision &&
          plan.running &&
          !plan.waiting &&
          ["pending", "recovering"].includes(plan.status) &&
          live.get(plan.device)?.transferControl &&
          packages.find((x) => x.id === plan.target)?.approval,
        "전송 상태가 변경되었습니다.",
      );
      if (action === "cancel-transfer") {
        plan.running = !!plan.current;
        plan.target = plan.current || plan.target;
        plan.revision = randomUUID();
        plan.status = "pending";
        plan.paused = false;
        plan.batch = null;
      } else plan.paused = action === "pause-transfer";
      audit(db, team, user.name, plan.app, action + " · " + plan.device);
      return { id: plan.id };
    }
    check(!plan?.waiting || action === "remove", "첫 장치 확인 대기 중");
    check(
      plan &&
        ["stop", "start", "restart", "rollback", "remove"].includes(action),
    );
    if (action === "rollback") {
      check(plan.previous, "이전 정상 버전 없음");
      plan.target = plan.previous;
    }
    plan.paused = false;
    plan.remove = action === "remove";
    plan.running = !["stop", "remove"].includes(action);
    plan.waiting = false;
    plan.batch = null;
    plan.status = "pending";
    plan.revision = randomUUID();
    pkg = packages.find((x) => x.id === plan.target);
  }
  audit(
    db,
    team,
    user.name,
    pkg.app,
    action +
      " · " +
      pkg.version +
      " · " +
      (p.dynamic || p.group || p.device || p.id || pkg.id),
  );
  return { id: pkg.id };
}
export function sync(db, d, { job, entries }) {
  const rows = db.catalog.filter((x) => x.team === d.team);
  const plans = rows.filter(
    (x) => x.kind === "software-plan" && x.device === d.id,
  );
  const permitted = (x) =>
    !x.waiting ||
    rows.some(
      (y) =>
        y.kind === "software-plan" &&
        y.batch === x.batch &&
        y.pilot &&
        y.status === "running",
    );
  if (job) {
    const pkg = rows.find(
      (x) => x.kind === "software" && x.id === job && x.approved,
    );
    check(
      pkg &&
        plans.some(
          (x) => permitted(x) && !x.paused && x.running && x.target === job,
        ),
    );
    if (pkg.approval) {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(file(pkg.id), "manifest.json")),
      );
      if (entries?.index != null) {
        const index = entries.index;
        check(
          Number.isInteger(index) &&
            index >= 0 &&
            index < manifest.chunks.length,
        );
        return {
          result: {
            data: fs
              .readFileSync(path.join(file(pkg.id), String(index)))
              .toString("base64"),
          },
        };
      }
      return { result: { manifest, signature: pkg.signature } };
    }
    return {
      result: {
        manifest: JSON.parse(pkg.payload),
        signature: pkg.signature,
        data: fs.readFileSync(file(job)).toString("base64"),
      },
    };
  }
  const { arch, allowed, reports } = entries;
  check(
    ["arm64", "x64"].includes(arch) &&
      Array.isArray(allowed) &&
      Array.isArray(reports),
  );
  let changed = false;
  const desired = [],
    metrics = [];
  for (const x of plans) {
    if (!permitted(x)) {
      desired.push({ app: x.app, hold: true });
      continue;
    }
    if (x.waiting) {
      x.waiting = false;
      changed = true;
    }
    const r = reports.find((r) => r.revision === x.revision);
    if (r) {
      const { status, logs, cpu, memory, retries } = r;
      metrics.push({
        id: x.id,
        transfer: r.transfer
          ? Object.fromEntries(
              ["bytes", "total", "rate", "tries"].map((k) => [
                k,
                Number.isSafeInteger(r.transfer[k]) && r.transfer[k] >= 0
                  ? r.transfer[k]
                  : 0,
              ]),
            )
          : undefined,
        logs: String(logs || "").slice(-3000),
        cpu: String(cpu || "").slice(0, 15),
        memory: String(memory || "").slice(0, 40),
        retries: Number(retries),
      });
      if (
        ["running", "stopped", "failed", "removed", "recovering"].includes(
          status,
        ) &&
        status !== x.status
      ) {
        changed = true;
        x.status = status;
        audit(db, d.team, "Agent", d.name, x.app + " · " + status);
        if (status === "running" && x.running && x.current !== x.target) {
          x.previous = x.current;
          x.current = x.target;
        }
        if (status === "failed" && x.current && x.current !== x.target)
          x.previous = x.current;
        if (status === "removed" && x.remove) {
          db.catalog = db.catalog.filter((y) => y.id !== x.id);
          continue;
        }
      }
    }
    const release = rows.find(
      (y) => y.kind === "software" && y.id === x.target && y.approved,
    );
    check(release);
    desired.push({
      paused: !!x.paused,
      version: release.version,
      approval: release.approval,
      runtime: release.runtime,
      platform: release.platform,
      sha256: JSON.parse(release.payload).sha256,
      revision: x.revision,
      app: x.app,
      target: x.target,
      running: x.running,
      remove: x.remove,
    });
  }
  live.set(d.id, {
    at: Date.now(),
    platform: ["win32", "darwin", "linux"].includes(entries.platform)
      ? entries.platform
      : null,
    transferControl: entries.transferControl === true,
    v2: entries.v2 === true,
    approvals: Array.isArray(entries.approvals)
      ? entries.approvals
          .filter((x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x))
          .slice(0, 256)
      : [],
    arch,
    allowed: allowed
      .filter((s) => typeof s === "string" && s.length < 60)
      .slice(0, 64),
    metrics,
  });
  return { changed, result: { desired } };
}

export async function cleanRepository(sql, db) {
  const { rows } = await sql.query(
    "SELECT id FROM software_cleanup ORDER BY created LIMIT 8",
  );
  for (const { id } of rows) {
    if (db.catalog.some((x) => x.id === id)) continue;
    await fs.promises.rm(file(id), { recursive: true, force: true });
    await sql.query("DELETE FROM software_cleanup WHERE id=$1", [id]);
  }
}

export function canInstall(id,pkg){return         online(id) &&
          live.get(id).arch === pkg.arch &&
          (!pkg.approval || live.get(id).v2) &&
          (pkg.runtime !== "host" ||
            (live.get(id).platform === pkg.platform &&
              live.get(id).approvals.includes(pkg.approval))) &&
          live.get(id).allowed.includes(pkg.app + "/" + pkg.runtime)}
