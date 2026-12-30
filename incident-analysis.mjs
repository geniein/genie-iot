export const eventNames = {
  "agent-start": "Agent 시작",
  offline: "서버 연결 끊김",
  online: "서버 재연결",
  isolated: "반복 장애 격리",
  "retry-reset": "자동 복구 횟수 초기화",
  exit: "런타임 종료",
  watchdog: "무응답 자동 복구 요청",
  recovered: "로컬 복구 완료",
  deployed: "배포 적용",
  "prepare-failed": "패키지 또는 디스크 검사 실패",
  "launch-failed": "기동 실패",
};
const advice = {
  cpu: "CPU 사용 추이와 직전 배포의 반복 처리 노드를 확인하세요.",
  ram: "메모리 추이와 대량 메시지 또는 context 사용량을 확인하세요.",
  disk: "로그와 백업 파일의 보존 기간을 확인하세요.",
  reserve: "작업 디스크의 여유 공간과 배포 최소 용량 설정을 비교하세요.",
  watchdog: "HTTP 검사 경로, 연속 실패 및 재시작 한도를 확인하세요.",
  http: "검사 경로의 응답 코드와 최근 플로우 변경을 확인하세요.",
  runtime: "런타임 로그에서 최초 종료 시점과 재시작 결과를 확인하세요.",
  offline: "Agent 서비스, 장치 전원과 브로커 연결을 확인하세요.",
  storage: "상태 디렉터리 권한과 디스크 여유 공간을 확인하세요.",
  equipment: "설비 전원과 연결 대상 주소 및 통신 경로를 확인하세요.",
};
export function analyze(d, incident, now = Date.now()) {
  const end = incident.resolved || now;
  const rows = [];
  function add(time, label) {
    if (time && time >= incident.opened - 600000 && time <= end + 600000)
      rows.push({ time, label });
  }
  for (const e of d.incidents) {
    add(e.opened, "발생 · " + e.message);
    add(e.acknowledged, "확인 · " + (e.actor || "담당자") + " · " + e.message);
    add(e.resolved, "해제 · " + e.message);
  }
  for (const e of d.agentEvents || [])
    add(
      e.time,
      (eventNames[e.kind] || e.kind) + (e.version ? " · v" + e.version : ""),
    );
  const outcomes = {
    success: "성공",
    failed: "실패",
    rollback: "이전 버전 복원",
  };
  d.versions.forEach((v, i) => {
    add(v.time, "v" + (i + 1) + " 배포 요청");
    add(
      v.finished,
      "v" + (i + 1) + " · " + (outcomes[v.outcome] || v.outcome || "종료"),
    );
  });
  add(d.lastTransfer?.time, d.lastTransfer?.message);
  return {
    rows: rows.sort((a, b) => a.time - b.time),
    advice: advice[incident.kind] || "장치 로그와 연결 상태를 확인하세요.",
    seconds: Math.max(0, Math.floor((end - incident.opened) / 1000)),
  };
}
