import { dataStatus } from "./data-status.mjs";
import { renewal } from "./identity.mjs";
import fs from "node:fs";
import { X509Certificate } from "node:crypto";
import { hash, token } from "./fleet.mjs";
function requireValue(ok, code, message) {
  if (!ok) throw Object.assign(Error(message), { code });
}
export function keyCommand(
  db,
  user,
  { action, team, id, name, days, app = "", control = false, deploy = false, industrial = false, invoke = false, assetScope = "" },
) {
  requireValue(
    user.role === "admin" && db.teams.includes(team),
    403,
    "관리자 전용",
  );
  const keys = db.catalog.filter(
    (x) => x.kind === "integration-key" && x.team === team,
  );
  let row, secret;
  if (action === "issue") {
    requireValue(
      typeof assetScope==="string" && (!assetScope || (industrial && /^[\p{L}\p{N}_.: -]{1,128}$/u.test(assetScope) && assetScope.trim()===assetScope)) &&
      typeof industrial === "boolean" && typeof invoke === "boolean" &&
        (!invoke || industrial) && (!industrial || app==="") &&
        typeof control === "boolean" &&
        typeof deploy === "boolean" &&
        (!(control || deploy) || !!app) &&
        typeof name === "string" &&
        name.trim() &&
        name.length <= 64 &&
        [7, 30, 90].includes(days) &&
        (app === "" ||
          db.projects.some((x) => x.team === team && x.name === app)),
      400,
      "이름, 프로젝트, 유효 기간을 확인하세요.",
    );
    secret = "fp_" + token();
    row = {
      kind: "integration-key",
      control,
      industrial,invoke,assetScope,
      deploy,
      team,
      app,
      id: token(),
      name: name.trim(),
      created: Date.now(),
      expires: Date.now() + days * 86400000,
      codeHash: hash(secret),
    };
    db.catalog.unshift(row);
  } else {
    row = keys.find((x) => x.id === id && !x.revoked);
    requireValue(action === "revoke" && row, 409, "활성 키를 선택하세요.");
    row.revoked = Date.now();
    delete row.codeHash;
  }
  db.audit.unshift({
    team,
    actor: user.name,
    name: row.name,
    app: row.app || "Platform",
    event:
      "API 키 " +
      (secret ? "발급" : "폐기") +
      (row.control ? " · 제어" : "") +
      (row.deploy ? " · 배포" : "") + (row.industrial?" · 설비 조회 "+(row.assetScope||"전체"):"") + (row.invoke?" · 설비 호출":""),
    time: Date.now(),
  });
  return { id: row.id, secret };
}
const device = {
  type: "object",
  properties: Object.fromEntries(
    [
      "id",
      "name",
      "team",
      "app",
      "group",
      "generation",
      "applied",
      "status",
      "online",
      "disabled",
    ].map((k) => [
      k,
      {
        type: ["generation", "applied"].includes(k)
          ? "integer"
          : ["online", "disabled"].includes(k)
            ? "boolean"
            : "string",
      },
    ]),
  ),
};
function operation(schema, detail = false) {
  return {
    get: {
      summary: detail ? "장치 상세" : "장치 목록",
      parameters: detail
        ? [
            {
              name: "id",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ]
        : [],
      responses: {
        200: { description: "OK", content: { "application/json": { schema } } },
        401: { description: "Invalid key" },
        404: { description: "Not found" },
      },
    },
  };
}
export function external(db, reports, path, auth) {
  if (path === "/api/v1/openapi.json")
    return {
      openapi: "3.0.3",
      info: { title: "Flow Platform", version: "1.0.0" },
      servers: [{ url: "/api/v1" }],
      security: [{ bearer: [] }],
      components: {
        securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
      },
      paths: {
        ...Object.fromEntries(["assets","history","aggregate","calls","remote"].map(action=>[
          "/industrial/"+action,{post:{
            summary:"산업 데이터 · "+action,
            requestBody:{required:true,content:{"application/json":{schema:{type:"object",
              required:action==="remote"?["revision","requestId","name","argument"]:[],
              properties:{...(action==="assets"?{unsPath:{type:"string",description:"속성 전체 경로. asset, property와 함께 지정할 수 없습니다.",example:"1공장/조립/펌프 01/진동"}}:{}),
                asset:{type:"string"},property:{type:"string"},kind:{type:"string"},
                requestId:{type:"string",format:"uuid"},revision:{type:"integer"},name:{type:"string"},
                argument:{type:"number"},from:{type:"integer"},until:{type:"integer"},interval:{type:"integer"}}}}}},
            responses:{[action==="remote"?202:200]:{description:"OK"},403:{description:"권한 부족"}}
          }}])),

        "/snapshots": {
          get: {
            ...operation({
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  name: { type: "string" },
                  app: { type: "string" },
                  time: { type: "integer" },
                },
              },
            }).get,
            summary: "배포 가능한 프로젝트 스냅샷 목록",
          },
        },
        "/devices": operation({ type: "array", items: device }),
        "/devices/{id}": operation(device, true),
        "/devices/{id}/commands": {
          post: {
            summary: "원격 제어 및 프로젝트 스냅샷 배포",
            parameters: operation(device, true).get.parameters,
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    additionalProperties: false,
                    required: ["action", "generation", "requestId"],
                    properties: {
                      action: {
                        type: "string",
                        enum: ["start", "stop", "restart", "deploy"],
                      },
                      generation: { type: "integer" },
                      requestId: {
                        type: "string",
                        pattern: "^[a-zA-Z0-9_-]{16,96}$",
                      },
                      snapshot: {
                        type: "string",
                        description: "deploy 시에만 필수",
                      },
                    },
                  },
                },
              },
            },
            responses: {
              202: { description: "명령 접수" },
              400: { description: "입력 오류" },
              401: { description: "키 오류" },
              403: { description: "권한 부족" },
              404: { description: "대상 없음" },
              409: { description: "상태 충돌" },
            },
          },
        },
      },
    };
  const key = apiKey(db, auth);
  if (path === "/api/v1/snapshots") {
    requireValue(
      key.deploy === true && key.app,
      403,
      "배포 권한이 필요합니다.",
    );
    return db.library
      .filter((x) => x.team === key.team && x.app === key.app)
      .map(({ id, name, app, time }) => ({ id, name, app, time }));
  }
  const rows = db.devices
    .filter((d) => d.team === key.team && (!key.app || d.app === key.app))
    .map(({ id, name, app, team, group, generation, disabled }) => ({
      id,
      name,
      app,
      team,
      group,
      generation,
      applied: reports.get(id)?.applied,
      status: reports.get(id)?.status,
      disabled: !!disabled,
      online: Date.now() - reports.get(id)?.seen < 8000,
    }));
  if (path === "/api/v1/devices") return rows;
  const row = rows.find((d) => path === "/api/v1/devices/" + d.id);
  requireValue(row, 404, "장치를 찾을 수 없습니다.");
  return row;
}
export async function status(store, user) {
  requireValue(user.role === "admin", 403, "관리자 전용");
  const start = performance.now();
  const {
    rows: [sizes],
  } = await store.sql.query(
    "SELECT pg_database_size(current_database())::float8 AS bytes,coalesce(sum(pg_total_relation_size(relid)),0)::float8 AS platform FROM pg_stat_user_tables WHERE schemaname=current_schema()",
  );
  const latency = Math.round(performance.now() - start);
  const dir = process.env.FLOW_PKI_DIR;
  const certificates = dir
    ? ["ca.pem", "server.pem"].map((name) => {
        try {
          const cert = new X509Certificate(
            fs.readFileSync(
              name === "server.pem" && process.env.MQTT_CERT
                ? process.env.MQTT_CERT
                : dir + "/" + name,
            ),
          );
          return {
            name,
            expires: Date.parse(cert.validTo),
            starts: Date.parse(cert.validFrom),
            fingerprint: cert.fingerprint256,
          };
        } catch {
          return { name, error: true };
        }
      })
    : [];
  return {
    ...sizes,
    dataEngine: await dataStatus(),
    latency,
    uptime: Math.floor(process.uptime()),
    rss: process.memoryUsage().rss,
    node: process.version,
    certificates,
    renewal,
  };
}

export function apiKey(db, auth) {
  requireValue(
    /^Bearer fp_[a-f0-9]{48}$/.test(auth),
    401,
    "API 키가 필요합니다.",
  );
  const digest = hash(auth.slice(7));
  const key = db.catalog.find(
    (x) =>
      x.kind === "integration-key" &&
      !x.revoked &&
      x.expires > Date.now() &&
      x.codeHash === digest,
  );
  requireValue(key, 401, "유효하지 않은 키입니다.");
  return key;
}
