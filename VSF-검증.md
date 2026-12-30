# 의장 30공정 UNS 검증

실행 중인 로컬 시뮬레이터에서 읽기 전용 수집 플로우를 검증한다. 4400은 설비 배치를 조회하는 HTTP 포트이며, 네 가지 검증값은 1502의 Modbus FC03 응답에서 가져온다. 1000부터 1600까지 120워드 간격으로 여섯 블록을 읽는다. 공정별 24워드 중 첫 워드의 비트 0, 2, 1을 온라인, 가동, 점유로 해석하고 네 번째 워드는 불량 수로 사용한다.

## 이 Mac에서 재실행

Docker와 Chrome, Java, Rust Agent 빌드, 기존 시뮬레이터 및 로컬 통신 노드 7종이 필요하다. 프로젝트 루트에서 아래 명령을 실행한다.

```sh
npm run build
npm run data:build
sh data-platform/test-lab.sh vsf
```

- 원본은 인접 프로젝트의 `node-red/assembly-30.json`이다. 라이브 배치에서 장치 포트가 달라질 수 있어 `/api/mes?equipment=1`을 조회하고 시뮬레이터의 `buildFlow`로 배포본의 장비 주소와 파서 설정을 갱신한다.
- 이 Mac의 `~/.node-red/node_modules`와 `~/Documents/dev/node/node-red/node_modules`에서 설치된 통신 노드를 임시 장치에 연결한다. MC 드라이버 호환 런타임은 시뮬레이터의 `mcRuntime()`으로 선택한다.
- 테스트가 임시 관리 서버, 브로커, PostgreSQL, Agent를 시작한다. 승인된 장치에 수집원과 UNS를 연결하고 30개 공정의 첫 출력에 PLC 메시지를 선별하는 함수와 속성별 Flow UNS Out을 추가해 배포한다.
- 검증 결과는 [Chrome 화면](recordings/vsf-uns.png) 및 [속성별 MQTT 표본](recordings/vsf-results.json)에 저장한다. 실행 후 임시 장치와 모델은 삭제된다. 새 실행마다 수집원과 태그 ID가 달라지므로 결과 파일을 운영 설정으로 가져오지 않는다.
- 검증 범위는 공정 PLC 속성 네 가지다. 개별 장비의 체결 결과, 비전, 바코드, OPC UA 및 제조사별 통신의 정확성이나 제어 명령은 검증 범위에서 제외한다.
