import { tr } from "./i18n.mjs";
import React, { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Info,
  TriangleAlert,
  CircleX,
  LoaderCircle,
  X,
} from "lucide-react";

const labels = {
  software: "소프트웨어 관리",
  accounts: "계정 관리",
  packages: "패키지 관리",
  runtimes: "Node-RED 버전 전환 요청",
  hosts: "호스트 관리",
  queue: "명령 큐 변경",
  vault: "백업 요청",
  provision: "현장 장치 관리",
  wave: "순차 배포 요청",
  "approve-device": "장치 승인",
  password: "비밀번호 변경",
  "rotate-admin": "관리자 키 교체",
  register: "장치 등록",
  invite: "접근 키 발급",
  project: "프로젝트 생성",
  account: "계정 생성",
  team: "팀 생성",
  snapshot: "스냅샷 저장",
  settings: "설정 저장",
  retire: "장치 등록 해제",
  rotate: "장치 키 교체",
  schedule: "배포 예약",
  cancel: "예약 취소",
  ack: "알림 확인",
  monitor: "모니터링 설정 저장",
  member: "권한 변경",
  suspend: "계정 상태 변경",
  revoke: "접근 권한 폐기",
  "end-sessions": "세션 종료",
  "reset-password": "비밀번호 재설정",
  pipeline: "파이프라인 등록",
  "abort-pipeline": "파이프라인 중단",
  editor: "편집 모드 변경",
  "agent-update": "Agent 업데이트",
  restore: "복원 배포",
  deploy: "플로우 배포",
  start: "시작",
  restart: "재시작",
  stop: "중지",
  promote: "다음 단계 배포",
  "retry-stage": "재배포",
};
const operations = {
  lock: "배포 잠금 변경",
  autoBackup: "배포 전 백업 변경",
  backup: "백업 생성",
  recover: "백업 복원",
  clone: "인스턴스 복제",
  recovery: "복구 정책 변경",
  packages: "패키지 변경",
  "remove-backup": "백업 삭제",
  runtime: "런타임 변경",
  campaign: "업데이트 일정 등록",
  release: "릴리스 등록",
  stack: "스택 등록",
  approve: "승인",
  revoke: "등록 철회",
  resume: "업데이트 재개",
  pause: "업데이트 일시 중지",
  cancel: "다음 회차 취소",
};
export function taskLabel(route, body) {
  if (route === "fleet-admin") return ({
    invites:"등록 코드 일괄 발급",
    save:"복구 정책 저장",
    apply:"그룹 복구 정책 변경 요청",
    delete:"복구 정책 삭제",
    renew:"인증서 갱신 요청",
  })[body.action] || "장치 관리";
  if(route==="updates")return "선택 업데이트 요청";
  if(route==="traffic")return "HTTP 우선 대상 전환";
 if(route==="managed-config")return {upload:"설정 저장 요청",remove:"설정 삭제 요청",download:"설정 다운로드"}[body.action];
  if(route==="operator-policy")return "운영자 정책 저장";
  if(route==="api-keys")return body.action==="issue"?"API 키 발급":"API 키 폐기";
  if (route === "notifications")
    return body.action === "retry" ? "알림 재시도 요청" : "채널 정책 저장";
  if (route === "device-groups")
    return (
      { tags: "태그 저장", create: "동적 그룹 등록", delete: "동적 그룹 삭제" }[
        body.action
      ] || "그룹 " + (labels[body.action] || "명령") + " 요청"
    );
  return (
    (route === "operations" || route === "lifecycle"
      ? operations[body.action]
      : labels[route === "command" ? body.action : route]) || "작업"
  );
}
export function Progress({ children }) {
  return (
    <div className="task-progress" role="status">
      <LoaderCircle size={17} aria-hidden="true" />
      {children}
    </div>
  );
}
const icons = {
  success: CheckCircle2,
  info: Info,
  warning: TriangleAlert,
  error: CircleX,
};
function Toast({ item, remove }) {
  const [paused, pause] = useState(false);
  useEffect(() => {
    if (paused || item.kind === "error" || item.kind === "warning") return;
    const timer = setTimeout(() => remove(item.id), 5000);
    return () => clearTimeout(timer);
  }, [item, paused, remove]);
  const Icon = icons[item.kind];
  return (
    <div
      className={"task-toast " + item.kind}
      onMouseEnter={() => pause(true)}
      onMouseLeave={() => pause(false)}
      onFocus={() => pause(true)}
      onBlur={() => pause(false)}
    >
      <Icon size={20} aria-hidden="true" />
      <div role={item.kind === "error" ? "alert" : "status"}>
        <b>{tr(item.title)}</b>
        {item.detail && <p>{tr(item.detail)}</p>}
      </div>
      <button
        type="button"
        aria-label={tr("알림 닫기")}
        onClick={() => remove(item.id)}
      >
        <X size={16} />
      </button>
    </div>
  );
}
export function useFeedback(data) {
  const [items, setItems] = useState([]);
  const pending = useRef(new Map());
  const serial = useRef(0);
  const remove = React.useCallback(
    (id) => setItems((list) => list.filter((x) => x.id !== id)),
    [],
  );
  function show(kind, title, detail, key) {
    const item = { id: ++serial.current, kind, title, detail, key };
    setItems((list) =>
      [
        ...list.filter((x) =>
          key ? x.key !== key : x.title !== title || x.detail !== detail,
        ),
        item,
      ].slice(-3),
    );
  }
  function accepted(route, body, result) {
    const label = taskLabel(route, body);
    if (
      route === "restore" ||
      (route === "lifecycle" && result.batch) ||
      (route === "command" && body.action === "deploy")
    ) {
      pending.current.set(result.batch, {
        label,
        count: result.count,
        ids: body.group ? body.ids : [result.id || body.id],
        started: Date.now(),
      });
      show(
        "info",
        tr(label) + tr(" 요청 접수"),
        result.count + tr("대의 적용 결과를 기다립니다."),
        result.batch,
      );
    } else if (
      ["command", "agent-update", "editor", "promote", "retry-stage"].includes(
        route,
      ) ||
      (route === "lifecycle" && body.action === "recovery") ||
      (route === "operations" && body.action === "runtime")
    ) {
      show(
        "info",
        tr(label) + tr(" 요청 접수"),
        tr("장치에서 처리한 후 상태가 갱신됩니다."),
      );
    } else show("success", tr(label) + tr(" 완료"));
  }
  useEffect(() => {
    if (!data || !pending.current.size) return;
    const devices = new Map(data.devices.map((d) => [d.id, d]));
    for (const [batch, { label, count, ids, started }] of pending.current) {
      if (Date.now() - started > 600000) {
        pending.current.delete(batch);
        show(
          "warning",
          tr(label) + tr(" 결과 확인 지연"),
          tr("배포 결과 화면에서 장치별 상태를 확인하세요."),
          batch,
        );
        continue;
      }
      const results = ids.flatMap((id) => {
        const d = devices.get(id);
        if (!d) return [];
        const version = d.versions.findLast((v) => v.batch === batch);
        return version ? [{ name: d.name, outcome: version.outcome }] : [];
      });
      if (results.length !== count) continue;
      const totals = (outcome) =>
        results.filter((x) => x.outcome === outcome).length;
      const failed = totals("failed"),
        rolled = totals("rollback"),
        replaced = totals("superseded");
      const waiting = totals("pending");
      if (waiting && !(failed || rolled)) {
        const progress = count - waiting;
        const job = pending.current.get(batch);
        if (progress > 0 && job.progress !== progress) {
          job.progress = progress;
          show(
            "info",
            tr(label) + tr(" 진행 중"),
            progress +
              " / " +
              count +
              tr("대 처리 · ") +
              Math.floor((progress * 100) / count) +
              "%",
            batch,
          );
        }
        continue;
      }
      if (!waiting) pending.current.delete(batch);
      const detail =
        count === 1
          ? results[0].name
          : [
              ["성공", totals("success")],
              ["실패", failed],
              ["자동 복원", rolled],
              ["대체", replaced],
              ["대기", waiting],
            ]
              .filter(([, n]) => n)
              .map(([k, n]) => k + " " + n + "대")
              .join(" · ");
      if (waiting) {
        const tracked = pending.current.get(batch);
        if (tracked.detail === detail) continue;
        tracked.detail = detail;
      }
      if (failed) show("error", tr(label) + tr(" 실패"), detail, batch);
      else if (rolled)
        show("warning", tr(label) + tr(" 실패 · 자동 복원"), detail, batch);
      else if (replaced)
        show("info", tr(label) + tr(" 요청이 후속 명령으로 대체됨"), detail, batch);
      else show("success", tr(label) + tr(" 적용 완료"), detail, batch);
    }
  }, [data]);
  return {
    accepted,
    show,
    toasts: (
      <div className="task-stack">
        {items.map((item) => (
          <Toast key={item.id} item={item} remove={remove} />
        ))}
      </div>
    ),
  };
}
