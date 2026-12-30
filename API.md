# 관리 콘솔 API

[M132–M136 설비 대시보드 편집, 게시 및 공유](M132-M136.md)

[M126–M131 산업 엔진 자동 전환, 백업과 설비별 접근 감사](M126-M131.md)

[M121–M125 설비 태그 매핑, 외부 API와 원격 호출](M121-M125.md)

관리 서버의 내부 JSON API입니다. 상태 확인을 제외하고 POST 요청을 사용하며 로그인과 접속권 교환 외에는 Authorization 헤더에 Bearer 토큰을 보냅니다. 사용자의 팀과 프로젝트 범위는 서버에서 결정합니다. 브라우저용 관리 주소 전체를 요청 본문이나 로그에 남기지 마세요.

| 경로 | 본문 필드 | 결과 |
|---|---|---|
| /fleet-admin | team, action | 관리자 전용. invites는 app, group, names를 받아 일회성 tickets를 반환합니다. save는 name, limit, reserveMiB, watchdog, watchdog5xx를 받습니다. apply는 정책 id, app, group, 장치별 세대 맵 expected를 받습니다. delete는 정책 id, renew는 장치 id와 현재 fingerprint를 받습니다. |
| /overview-events | 빈 본문 | 인증된 POST SSE. ready, change, heartbeat 신호를 수신하면 기존 /overview에 revision, cursor, focus를 전송해 변경분을 조회합니다. |
| /vault | action, team, id, expected, sourceId, sourceGeneration, archive | 관리자 전용 restore-new는 대상 id와 expected 세대, 원본 장치와 세대, 백업 ID를 받습니다. 성공은 복원 요청 접수입니다. 대상의 lastTransfer와 versions에서 파일 설치와 배포 성공을 각각 확인합니다. |
| /updates | team, action, targets | 관리자 전용. list는 장치별 업데이트 후보 배열을 반환합니다. apply는 eligible인 행의 id, kind, title, current, version, release, generation, revision, app, group을 targets에 그대로 보냅니다. 동일 프로젝트·그룹·종류·배포본 1~100대, Node-RED는 1대입니다. 상태 변경으로 409가 반환되면 다시 조회합니다. 성공은 요청 접수를 의미합니다. |
| /notifications | team, action | 관리자용 list, policy, retry. policy에는 channel, revision, project, kinds, minutes가 필요합니다. retry에는 channel, incident, phase를 보냅니다. |
| /device-groups | team, action | tags는 id, previous, tags, create는 name, app, group, tags를 사용합니다. delete는 규칙 id, start·stop·restart는 규칙 id와 targets 배열을 받습니다. |
| /software | team, action | list에서 policy와 버전 보호 상태를 확인합니다. policy, pin, unpin, archive, archive-old, restore-package, purge를 지원합니다. 동적 그룹 배포는 dynamic과 대상 순서대로 id, generation을 담은 targets 배열을 지정합니다. |
| /login | login, password | secret 세션 토큰. 8시간 유효 |
| /logout | 빈 객체 | 현재 로그인 세션 종료 |
| /overview | 선택 필드 revision, cursor, focus | 처음에는 전체 상태와 revision 반환. 같은 revision을 보내면 updates 배열 반환. focus는 표본을 받을 장치 ID |
| /member | id, name, role, project | 관리자가 구성원 이름·역할·범위를 수정. role은 viewer 또는 operator, 빈 project는 팀 전체 |
| /suspend | id, suspended | 관리자가 계정 정지 또는 재활성화. suspended는 불리언 |
| /end-sessions | id | 관리자가 대상 계정의 세션 종료 |
| /password | current, password | 본인 비밀번호 변경 |
| /reset-password | id, password | 관리자가 비밀번호 재설정 |
| /schedule | id, flows, due, 선택 필드 group, ids, profile | 예약 ID 반환. due는 Unix 밀리초. 그룹 배포는 조회 순서대로 전체 대상 ids 필요 |
| /cancel | id | 관리자 또는 예약자가 대기 중인 작업 취소 |
| /command | id, action, 선택 필드 expected, group, ids, flows, profile | action은 start, stop, restart, deploy 중 하나. expected는 장치 ID를 키로 하는 세대 번호 매핑 |

예약 상태는 pending, submitted, cancelled, blocked 중 하나입니다. submitted는 장치 실행 완료를 보장하지 않습니다. 권한 부족은 403, 만료된 인증은 401, 대상 변경 등 요청 충돌은 409입니다. 409 발생 시 최신 상태와 대상을 다시 확인하세요.

| M3 경로 | 본문 필드 | 동작 |
|---|---|---|
| /retire | id, name, expected | 관리자 전용입니다. 오프라인 원격 장치의 정확한 이름과 현재 generation이 필요합니다. 배포 예약이나 진행 중인 파이프라인과 연결돼 있으면 409를 반환합니다. |

장치 보고의 agentUptime은 초 단위입니다. restarts와 reconnects는 현재 Agent의 누적 횟수이며 recovered와 stateError는 복구 및 저장 오류 여부입니다. 이전 Agent는 이 필드를 생략합니다.

## M4 배포 관리

| POST 경로 | 본문 필드 | 동작 |
|---|---|---|
| /command, /schedule | 배포 시 선택 필드 healthPath | 플로우의 고정 GET 경로. 빈 문자열은 검사 생략 |
| /snapshot | id, name, flows, profile, healthPath, note, includeEnv, expected | 장치의 초안 저장. includeEnv가 true이면 환경변수 포함 |
| /restore | id, expected, version 또는 snapshot, restoreEnv | 장치의 현재 generation을 검사하고 새 버전 배포. version은 1부터 시작 |
| /resource-history | team, ids, minutes | 장치 1~3대의 10·60·360·1440분 CPU, 메모리, 디스크 시계열. 60분 이상 조회 시 분별 평균과 최대치 |
| /pipeline | id, name, snapshot, stages, 선택 필드 waitMinutes, protectedFinal | 그룹 순서대로 단계 생성. 단계 간 대기 0~1440분, protectedFinal=true이면 마지막 단계와 재시도는 생성자 외 관리자만 승인 |
| /promote | id, index | 파이프라인의 현재 index에 해당하는 단계 승인 |
| /retry-stage | id, index, attempt | 마지막 요청 단계의 attempts 길이를 attempt로 전달. 실패 장치만 재시도 |
| /abort-pipeline | id, index | 이후 승인과 재시도 중단 |

장치 versions 배열의 batch는 일괄 배포 식별자입니다. outcome은 pending, success, rollback, failed, superseded 중 하나입니다. 기존 기록에는 없을 수 있습니다. finished는 결과 확정 시각(ms), activeVersion은 당시 보고된 버전입니다. 파이프라인 index는 요청한 단계 수이며 최종 완료는 completed로 확인합니다.

## M5 모니터링

- POST /overview의 devices와 updates에 장치별 monitor, incidents, probeCapable, probePath, probeCode, probeMs가 포함됩니다. 검사 미실행은 0, 연결 또는 응답 파싱 실패는 -1입니다. 처음 연결하기 전에는 검사 필드가 없을 수 있습니다.
- POST /monitor에 id, cpu, ram, path를 보냅니다. 임계값은 1~100의 정수이고 path는 마지막 배포의 healthPath 또는 반복 검사를 끄는 빈 문자열입니다. 운영자는 권한 범위의 원격 장치를 설정할 수 있습니다. 호스팅 장치 설정은 관리자 전용입니다.
- POST /ack에 장치 id와 장애 ID인 event를 보냅니다. 조회자는 처리할 수 없습니다. 이미 처리한 경우 HTTP 409를 반환합니다. opened, acknowledged, resolved는 밀리초 단위이며 actor는 확인자입니다.

## M6 관리자 접속과 동기화

| 경로 | 요청 | 결과 |
|---|---|---|
| GET /ready | 로컬, 인증 없음 | PostgreSQL 확인 성공 시 200, 준비되지 않았으면 503 |
| POST /admin-ticket | 장기 관리자 키 인증 | 30초 일회용 ticket 발급 |
| POST /exchange | ticket, 인증 헤더 불필요 | 관리자 세션 secret 발급. 만료·재사용 시 401 |
| POST /rotate-admin | 관리자 인증 | 키를 교체하고 관리자 세션과 접속권 일괄 폐기 |

/overview의 직전 revision과 cursor를 함께 보내면 updates에 변경된 장치와 focus 장치가 포함됩니다. 생략된 monitor와 incidents는 기존 값을 유지합니다. 보고가 끊긴 장치는 serverTime과 마지막 seen의 차이가 8000ms 이상이면 오프라인으로 표시합니다. revision 변경 시 전체 응답으로 교체합니다. cursor를 생략하면 기존 방식대로 전체 장치 상태를 돌려줍니다.

## 런타임과 관리형 Agent

- POST /register의 선택 필드 runtime은 process 또는 docker입니다. docker는 관리자만 로컬 호스팅 port와 함께 지정할 수 있습니다. size는 small, medium, large 중 하나입니다. 원격 장치는 장치 호스트에서 실행 방식을 정합니다.
- 장치 보고에 runtimeDriver, runtimeSize, runtimeImage, runtimeStats와 managedUpdates가 추가됩니다. Docker 런타임 통계는 호스트 통계와 구분됩니다.
- 관리자 전용 POST /agent-update에 id, expected(장치 generation), version을 보냅니다. 대상은 편집 모드가 꺼진 온라인 관리형 원격 장치입니다. 응답 id는 업데이트 작업 ID입니다. 장치의 upgrade와 updateState에서 요청 및 진행 상태를 확인합니다. 요청과 최종 결과는 감사 기록에 남습니다.

## 인프라 운영 API · Agent 0.8.0

POST /operations에 관리자 Bearer 인증과 공통 필드 team, action을 보냅니다. 목록은 관리자 /overview 응답의 catalog와 campaigns에서 읽습니다.

| action | 추가 필드 | 처리 |
|---|---|---|
| stack | name, tag | 로컬 flow-platform-runtime 태그의 이미지 ID, Node.js와 Node-RED 버전 등록 |
| runtime | id, expected, stack, network, migrate | 실행 환경 변경. id는 장치 ID, expected는 generation, stack은 등록 ID 또는 기본 이미지용 빈 문자열. 기존 호스팅 프로세스 전환 시 migrate를 true로 지정 |
| release | name, channel, envelope, publicKey | release.json을 파싱한 envelope와 검증용 공개키 PEM. 서버 RELEASE_PUBLIC_KEY 설정이 우선 |
| approve, revoke | id | 카탈로그 항목 승인 또는 신규 사용 중지 |
| campaign | name, id, app, group, ids, start, duration, batch, interval | id는 승인된 릴리스 ID, ids는 호환 대상의 순서가 고정된 ID 배열. start는 Unix 밀리초, duration은 1~1440분, batch는 1~100대, interval은 0~1440분 |
| pause, resume, cancel | id | 캠페인 일시중지, 실패 재시도 및 재개, 후속 발행 취소 |

network.mode는 isolated, restricted, bridge 중 하나입니다. restricted의 network.rules는 ip와 port를 가진 객체의 배열입니다. 예시는 문서용 주소입니다.

```json
{"mode":"restricted","rules":[{"ip":"192.0.2.10","port":1883},{"ip":"192.0.2.20","port":502}]}
```

장치의 network는 요청 정책이며 runtimeNetwork는 Agent가 보고한 실제 모드입니다. migration.phase가 done일 때 이관이 완료됩니다. 이전 상태 복귀와 실패는 각각 rolledBack, failed입니다. 캠페인은 scheduled, running, paused, blocked, cancelled, done 중 하나이며 targets에 장치별 작업과 회차, 완료 시각 또는 오류를 기록합니다.

## 런타임 수명 주기

관리자용 POST `/lifecycle` 요청에 team, id, expected(현재 generation), action을 보냅니다. 변경 충돌 시 409 응답을 확인하고 최신 상태를 다시 조회하세요.

| action | 추가 입력 |
| --- | --- |
| recovery | limit 정수 0~8, 0은 자동 재시작 해제 |
| packages | profile에 승인된 프로필 이름 지정 |
| backup | volume이 true이면 중지한 로컬 Docker 인스턴스의 데이터도 복사 |
| recover | backup에 백업 ID 지정 |
| clone | backup, name, port 지정 |
| remove-backup | backup에 삭제할 백업 ID 지정 |

복원과 복제에서 restoreEnv를 true로 설정하면 백업 당시의 환경변수도 적용됩니다. 원격 장치 등록 요청에서 pendingApproval을 true로 설정하면 관리자 승인 전에는 런타임 구성을 전달하지 않습니다.

## 그룹 순차 배포

관리자 전용 POST `/wave`에서 작업을 요청하고 `/overview`의 waves와 targets에서 결과를 조회합니다.

- create 요청은 action, team, app, group, snapshot, size(1~100), threshold(1~100%), expected(그룹 내 장치 ID별 현재 generation)를 받습니다.
- stop 또는 rollback 요청은 action, team, id(순차 배포 ID), status(마지막 조회 상태)를 받습니다. stop은 running에서, rollback은 stopped, blocked, partial, done에서 허용합니다.
- 권한이 없으면 403, 대상 또는 작업 상태가 바뀌면 409를 반환합니다.

## 설비 관제

- POST `/monitor`에서 id, cpu, ram, path와 함께 disk(1~100), factory, line, equipment(각 64자 이내)를 설정합니다. 위치는 상위 단계부터 지정하고 빈 문자열로 해제합니다. 새 선택 필드를 생략하면 기존 값이 유지됩니다.
- POST `/overview`의 장치별 monitor에는 위치, 임계값, 마지막 통신 방식이 포함됩니다. focus에 지정한 장치의 samples에는 disk 백분율이 추가됩니다. 관리자가 처음 조회하면 channels에 외부 알림 정책 요약도 포함됩니다.
- POST `/report`에는 team, days(1, 7, 30), ids(장치 ID 배열)를 전달합니다. 팀, 프로젝트 범위를 벗어나는 장치를 포함하면 403을 반환합니다. data는 장치 및 장애 유형별 발생, 확인, 해제 건수와 해제 건의 누적 복구 시간(duration, 밀리초), 발송 재시도를 소진한 장애 건수(failed)를 제공합니다. deployments는 해당 기간의 배포 이력입니다.
- 외부 Webhook의 phase는 open, escalate, resolved 중 하나입니다. 본문에는 incident, instance, team, project, name, location, severity, kind, opened, resolved가 포함됩니다. 시각은 Unix 밀리초입니다.

## 현장 장치 관리

관리자 전용 POST `/provision`은 team과 action을 받습니다.

| action | 입력 |
| --- | --- |
| invite | name, app, group. 15분 동안 한 번만 쓸 수 있는 code와 id 반환 |
| cancel | 미사용 등록 코드의 id |
| environment | app, group, expected(대상 ID별 generation), patch(FLOW_ 접두사와 문자열 또는 null) |
| revoke | 장치 id, expected, fingerprint |
| replace | 신규 장치 id, expected, 원본 세대 previous, 백업 ID backup |

등록 전용 HTTPS 포트의 POST `/enroll`은 Bearer 등록 코드와 P-256 SPKI PEM publicKey를 받아 새 장치를 승인 대기로 생성합니다. renew가 true이면 유효한 기존 클라이언트 인증서와 장치 토큰을 확인하고 인증서를 교체합니다. 본문과 인증 헤더는 로그에 남기지 마세요. 관리자 승인은 기존 POST `/approve-device`의 id와 expected를 사용합니다.

## 암호화 런타임 백업

관리자용 POST `/vault`에 team, id, expected(현재 generation), action을 전달합니다. capture는 즉시 요청, schedule은 hours(0, 1, 6, 12, 24, 168)와 keep(1~90)을 사용합니다. 0시간은 정기 백업 해제입니다. verify, restore, delete는 archive에 보관본 ID를 지정합니다. 작업 진행 상황은 overview에서 transfer, lastTransfer, backupPolicy와 catalog 중 kind가 archive인 항목을 조회합니다.

장치 전용 POST `/runtime-data`는 서버가 발행한 장치별 작업과 유효한 토큰을 요구합니다. 원격 장치는 등록된 mTLS 인증서도 필요합니다. 데이터 본문과 인증 헤더는 로그에 기록하지 마세요.

## M15 순차 실행

관리자만 `POST /queue`를 사용할 수 있습니다. 모든 요청에 `team`과 장치 `id`가 필요합니다.

| action | 추가 필드 | 동작 |
|---|---|---|
| list | 없음 | entries를 최신 등록순으로 반환 |
| enqueue | expected, steps, ttl?, retries? | 현재 세대를 확인하고 배열 순서대로 등록 |
| cancel | commandId | 대기 또는 재시도 대기 항목 취소와 후속 명령 차단 |
| retry | commandId, expected, ttl?, retries? | 같은 세대의 실패, 복원, 만료 또는 차단된 항목 하나만 새로 등록 |

`steps`의 각 항목은 `action`에 stop, start, restart, deploy를 사용합니다. deploy에는 같은 팀의 스냅샷 ID인 `snapshot`이 필요합니다. 대상 장치의 현재 환경변수를 사용합니다. ttl은 등록 시점부터 30~86400초이며 기본값은 3600초입니다. retries는 0~3이며 기본값은 0입니다.

```json
{"action":"enqueue","team":"기본 팀","id":"d0","expected":2,"steps":[{"action":"stop"},{"action":"start"}],"ttl":3600,"retries":1,"requestId":"43af24ae-b385-47dc-b61e-b004ce0309b9"}
```

`/command`와 `/queue` 변경에는 선택적으로 requestId를 보냅니다. 영문자, 숫자, 밑줄, 하이픈을 16~96자 사용합니다. 동일 주체의 24시간 내 동일 요청은 기존 응답을 돌려줍니다. ID를 다른 내용에 재사용하면 409를 반환합니다. 네트워크 재전송에는 원래 ID를 유지하세요. UI에서 새로 요청하면 새 ID를 발급합니다.

## M17·M18 호스트 API

관리자 전용 POST /hosts에서 team과 action을 사용한다. create는 호스트 이름 name, 선택 항목 app과 group, 1~32개의 instances 배열을 받는다. 각 항목에 name, 정수 port, mode를 지정한다. monitor는 관찰 전용이며 managed는 새 관리 런타임이다. 생성 응답에만 인증 키가 포함된 manifest가 반환된다. list는 키를 제외한 소속 항목과 상태를 제공한다. remove에는 호스트 id가 필요하며 기존 관리 인스턴스가 남아 있으면 409를 반환한다. [운영 가이드](M17-M18.md)를 참고한다.

## M25.5 가입 및 계정 복구

아래 경로는 JSON POST 요청을 받는다. 관리자는 /overview의 access에서 가입 정책과 요청 ID를 조회한다. 초대 및 재설정 코드는 발급 응답으로 한 번만 반환된다.

| 경로 | action | 필드와 동작 |
|---|---|---|
| /access | status | firstRun은 계정이 한 번도 등록되지 않은 상태, setup은 비밀번호 관리자 미등록 상태. mode와 otp 포함 |
| /access | bootstrap | 초기 설정 전 로컬 동일 출처에서만 name, login, password로 관리자 생성. OTP 설정 시 otp 필수. 완료 후 재요청은 409 |
| /access | signup | name, login, password 및 초대 시 code. 승인 대기 시 pending 반환 |
| /access | forgot | login. 등록 여부와 관계없이 동일한 성공 응답 |
| /access | reset | code, password. 기존 세션 종료 |
| /accounts | setup | 관리자 인증 필수. name, login, password로 최초 계정 생성 |
| /accounts | policy | mode는 invite, approval, public 중 하나. team은 일반 가입 대상 |
| /accounts | invite | team과 role(viewer 또는 operator)로 초대 링크용 코드 발급 |
| /accounts | approve, cancel | id로 가입 승인 또는 요청·링크 취소 |
| /accounts | issue-reset | 비밀번호 찾기 요청 id로 재설정 링크용 코드 발급 |

/accounts는 관리자만 호출할 수 있다. 관리자 OTP를 활성화한 경우 /login에서 mfa가 true로 반환되면 login, password, otp를 함께 다시 제출한다.

## M58 외부 조회 API

관리자 콘솔의 플랫폼 관리에서 팀 또는 프로젝트를 선택하고 7일, 30일, 90일 중 유효 기간을 지정해 키를 발급합니다. 발급 직후 한 번만 원문을 확인할 수 있습니다. 폐기 시 즉시 무효화됩니다. 발급과 폐기는 감사 기록에 남습니다.

- GET /api/v1/openapi.json 은 인증 없이 스키마만 제공합니다.
- GET /api/v1/devices 는 허용 범위 안의 장치 목록을 반환합니다.
- GET /api/v1/devices/{id} 는 같은 범위의 단건 조회입니다. 범위 밖 장치는 404, 폐기·만료·누락된 키는 401입니다.

```sh
curl -H "Authorization: Bearer $FLOW_API_KEY" http://127.0.0.1:3100/api/v1/devices
```

기존 루프백 바인딩을 유지합니다. 다른 호스트에서 연동하려면 인증된 TLS 프록시에서 /api/v1/ 경로만 전달하고 upstream Host는 127.0.0.1:3100으로 설정합니다. 환경변수, 로그 및 플로우 원문은 반환하지 않습니다.

## M67 외부 장치 제어

플랫폼 관리 → 외부 연동에서 프로젝트를 선택하고 시작·중지·재시작 또는 스냅샷 배포를 선택합니다. 기존 키는 조회 전용으로 유지됩니다. 팀 전체 쓰기 키는 발급할 수 없습니다. 원격 장치에 운영자 정책이 적용되며 관리자 전용 호스팅 장치는 제외됩니다.

- GET /api/v1/devices/{id} 에서 최신 generation을 조회합니다. online, applied, status로 실제 적용 상태를 확인할 수 있습니다.
- GET /api/v1/snapshots 는 배포 권한이 있는 프로젝트의 스냅샷 ID와 이름, 앱, 저장 시각을 반환합니다.
- POST /api/v1/devices/{id}/commands 는 action, generation, requestId를 받습니다. action은 start, stop, restart, deploy 중 하나입니다. deploy에는 같은 프로젝트의 snapshot ID가 필요합니다. 장치의 기존 환경변수를 유지합니다.

```sh
curl -X POST -H "Authorization: Bearer $FLOW_API_KEY" -H 'Content-Type: application/json' \
  -d '{"action":"deploy","generation":7,"requestId":"plant01-deploy-0001","snapshot":"SNAPSHOT_ID"}' \
  "http://127.0.0.1:3100/api/v1/devices/$DEVICE_ID/commands"
```

202는 접수 결과입니다. 응답의 generation과 장치의 applied를 비교하고 실행 상태와 실제 HTTP 응답을 확인하세요. 동일 키에서 같은 요청은 24시간 동안 같은 requestId로 재전송할 수 있습니다. 영숫자와 밑줄, 하이픈 16~96자를 사용합니다. 다른 내용으로 재사용하거나 세대가 변경된 경우 409입니다. 오프라인 장치는 재연결 후 적용될 수 있습니다.

기존 FLOW_ALERT_FILE의 webhook 채널에 `"commands":true`를 추가하면 명령 접수 이벤트도 전달합니다. 팀, 프로젝트 필터와 일시 중지를 적용합니다. 접수 순간 일시 중지된 채널은 이벤트를 생성하지 않습니다. 경보 유형, 심각도와 지연 시간은 명령 접수에 적용되지 않습니다. 전송 데이터는 kind, batch, id, action, generation, requestId, team, project, opened입니다. kind는 command.accepted이며 batch로 중복을 판별하세요. 동일 트랜잭션에서 발송 대기열을 저장하고 실패 시 최초 포함 최대 4회 시도합니다. 미전송 이력은 발송 예정 시각으로부터 7일 후 정리합니다.
