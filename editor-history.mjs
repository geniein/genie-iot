import { execute } from "./fleet.mjs";
import { checkPath } from "./rollout.mjs";

// The editor sends a v1 node array or a v2 envelope. Never persist its
// authentication headers, credential updates, or encrypted credential store.
export function recordEditorDeploy(db, user, id, body, reports) {
  const payload = JSON.parse(body.toString("utf8"), (key, value) =>
    key === "credentials" ? undefined : value,
  );
  const flows = Array.isArray(payload) ? payload : payload?.flows;
  const device = db.devices.find((d) => d.id === id);
  if (!device?.editorHash) throw Error("편집 세션이 종료되었습니다.");
  const current =
    device.versions[reports.get(id)?.current - 1] ?? device.versions.at(-1);
  let healthPath = current?.healthPath || "";
  try {
    checkPath(healthPath, flows);
  } catch {
    healthPath = "";
  }
  const previous = db.library.find(
    (x) => x.sourceId === id && x.editorSequence,
  );
  const sequence = (previous?.editorSequence || 0) + 1;
  const result = execute(
    db,
    user,
    "/snapshot",
    {
      id,
      flows,
      profile: current?.profile || "",
      healthPath,
      name: "Node-RED #" + sequence + " · " + device.name.slice(0, 40),
      note:
        "편집기에서 직접 배포 · 자동 저장" +
        (current?.healthPath && !healthPath
          ? " · 기존 상태 확인 경로 제외"
          : ""),
    },
    reports,
  );
  db.library[0].editorSequence = sequence;
  return result;
}
