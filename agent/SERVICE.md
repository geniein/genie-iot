# Flow Agent 0.23.0 서비스 설치

이 문서는 수동 서비스 구성용입니다. 대상 OS 및 CPU에 맞는 패키지를 빈 폴더에 풉니다. Agent 자체에는 Node.js와 npm이 필요 없습니다. Node-RED를 나중에 자동 설치하려면 [표준 설치 파일](../M81-M90.md)을 사용하세요.

## 준비

서버에서 원격 인스턴스를 등록하고 장치별로 별도의 구성 폴더에 네 파일을 준비합니다. 토큰은 실행 명령의 DEVICE_TOKEN 값 48자만 저장합니다.

- device.token 파일에 장치 토큰을 저장하고 관리자만 읽도록 권한을 제한합니다.
- ca.pem 파일에 MQTT와 편집기 TLS 서버의 CA 인증서를 저장합니다.
- update.pub 파일에 신뢰하는 업데이트 서명용 Ed25519 공개키 PEM을 저장합니다. 개인키는 빌드 호스트에만 둡니다.
- agent.env 파일에 다음 환경 설정을 작성합니다. 포트가 중복되지 않도록 확인하세요.

```ini
MQTT_HOST=control.example.org
MQTT_TLS_PORT=8883
EDITOR_TLS_PORT=9443
RED_PORT=1880
OFFLINE_START=1
UPDATE_SOURCE=https://control.example.org/releases
```

## Linux

```sh
sudo sh agent/install-linux.sh edge01 /secure/edge01
sudo systemctl status flow-agent@edge01
sudo journalctl -u flow-agent@edge01 -n 50
```

마지막 인자로 --stage를 지정하면 파일과 계정만 준비합니다. 서비스 활성화는 생략됩니다. 설치 경로는 /opt/flow-platform-edge01, 상태 경로는 /var/lib/flow-agent-edge01입니다. 기존 설치를 덮어쓰지 않습니다.

## Windows

관리자 PowerShell에서 조직이 검증한 WinSW 실행 파일 경로를 지정합니다. 서비스는 LocalService 계정으로 실행됩니다.

```powershell
.\agent\install-windows.ps1 -Instance edge01 -Config C:\Secure\edge01 -WinSW C:\Tools\WinSW.exe
Get-Service flow-agent-edge01
```

설치 루트는 Program Files, 기록 루트는 ProgramData 아래의 flow-agent-edge01입니다. 설치 후 콘솔의 장치 상세에서 호스트명과 CPU 정보를 확인하고 승인 대기 중이면 승인합니다. 같은 서비스 계정은 해당 계정이 관리하는 다른 장치의 파일에 접근할 수 있으므로 신뢰 영역이 다른 장치는 호스트를 분리하세요.

## 일회성 코드로 원격 등록

관리자가 발급한 15분 유효 코드를 현장에 안전하게 전달합니다. 기존 토큰으로 등록한 장치는 그대로 사용할 수 있습니다. 새 장치는 등록 전 구성 폴더에 서버에서 받은 ca.pem과 agent.env, update.pub를 준비합니다. CA 지문은 별도의 신뢰할 수 있는 경로에서 확인하세요. 코드 파일은 구성 폴더 바깥에 두고 다른 사용자가 읽지 못하도록 제한합니다.

```sh
./flow-agent --enroll-dir /secure/edge01 control.example.org 9443 < /secure/one-time-code
```

Windows PowerShell에서는 아래 명령을 사용합니다.

```powershell
Get-Content -Raw C:\Secure\one-time-code | .\flow-agent.exe --enroll-dir C:\Secure\edge01 control.example.org 9443
```

이 과정에서 장치가 개인키를 생성하고 공개키를 서버로 보냅니다. device.key, device.pem, device.token이 구성 폴더에 생깁니다. 기존 파일이 있으면 등록을 중단합니다. 설치 스크립트는 이 파일을 서비스 디렉터리에 복사합니다. 서비스가 연결되면 관리자가 콘솔에서 현장의 인증서 SHA-256 지문을 대조하고 승인해야 합니다. 등록 후 코드 파일을 제거하고 서비스 계정과 관리자만 키에 접근하도록 제한합니다.

### 갱신

인증서는 발급 후 90일간 유효합니다. 0.12부터 승인된 장치가 mTLS로 연결되면 만료 14일 전부터 자동 갱신을 시작합니다. Agent는 기존 개인키를 유지하면서 상태 디렉터리에 새 인증서를 저장하고 MQTT를 다시 연결합니다. 새 인증서로 보고한 뒤에만 이전 인증서의 지문을 폐기합니다. 편집기나 데이터 전송이 진행 중이면 완료 후 전환합니다. 설치 당시의 인증서와 상태 디렉터리의 .renewed-*.pem을 모두 유지하세요. 오프라인 상태에서 만료되면 새 등록이 필요합니다.

수동 갱신을 하려면 유효한 현재 인증서와 토큰이 모두 필요합니다. 이미 자동 갱신된 경우 상태 폴더에서 콘솔 지문과 일치하는 최신 인증서를 구성 폴더의 device.pem으로 복사하세요. 만료되기 전에 유지보수 시간을 확보하고 서비스를 중지한 뒤 등록 당시의 구성 폴더에서 실행합니다.

```sh
./flow-agent --enroll-dir /secure/edge01 control.example.org 9443 renew
sudo install -o root -g flow-agent -m 640 /secure/edge01/device.pem /etc/flow-agent/edge01.pem
sudo systemctl restart flow-agent@edge01
```

Windows에서는 새 device.pem을 설치 경로의 같은 이름으로 교체하고 서비스를 재시작합니다. 갱신 즉시 서버에서 이전 인증서의 지문은 무효가 됩니다. 개인키와 토큰은 유지됩니다. 인증서가 이미 만료되거나 폐기된 경우 새 장치 등록과 교체 복원 절차를 사용하세요.

### 현장 진단

구성 폴더에 선택적으로 field.json을 작성합니다. 설치 후 Linux는 /etc/flow-agent/edge01.field.json, Windows는 설치 폴더의 field.json을 읽습니다. 직접 실행 시 FIELD_CONFIG에 파일 경로를 지정합니다. 현장 운영자가 통신 허용을 확인한 장비만 등록하세요. 아래 주소는 로컬 테스트용입니다.

```json
[
  {"name":"PLC A","kind":"PLC","address":"127.0.0.1:102"},
  {"name":"전력계","kind":"Modbus TCP","address":"127.0.0.1:502"},
  {"name":"데이터 서버","kind":"OPC UA","address":"127.0.0.1:4840"},
  {"name":"현장 브로커","kind":"MQTT","address":"127.0.0.1:1883"}
]
```

최대 8개의 고정 IP와 포트를 약 30초 간격으로 검사합니다. PLC와 Modbus TCP는 TCP 연결 가능 여부만 확인합니다. OPC UA는 HEL에 대한 ACK, MQTT는 평문 MQTT 3.1.1 익명 연결 요청의 CONNACK을 확인합니다. 인증이 필요한 브로커에서는 연결 거절이 표시될 수 있습니다. 태그나 레지스터를 읽거나 쓰지 않으며 공정 상태 및 인증 세션의 정상 여부까지 판정하지 않습니다. 현장 파일은 백업과 교체 대상에서 제외됩니다.

## 원격 런타임 데이터 백업

0.22에서는 Rust Agent가 백업과 복원을 직접 처리합니다. 서버와의 HTTPS 전송은 인증서와 장치 토큰을 함께 사용하며 등록 및 편집기와 동일한 포트를 이용합니다.

서버 관리 화면에서 인프라 운영 → 암호화 백업을 선택합니다. flows_cred.json과 .config.runtime.json, context, lib, files, user-files를 백업합니다. 파일 한도는 합계 24 MiB와 4,096개입니다. 심볼릭 링크, 하드링크, 외부 경로를 포함하지 않습니다. 사용자 데이터 파일은 Node-RED 사용자 디렉터리 아래 files 또는 user-files에 보관하세요. 메모리에만 있는 Context와 외부 비밀 저장소는 별도로 관리하세요.

자동 백업은 실행을 중단하지 않습니다. 일관된 시점의 백업은 런타임을 중지한 뒤 생성하세요. 복원할 때는 Agent를 연결한 상태로 런타임만 중지합니다. 먼저 무결성을 검증하고 복원 및 시작을 누릅니다. 이전 파일은 상태 폴더의 .before-작업ID 아래에 남습니다. 기존 파일의 보관과 삭제는 현장에서 관리합니다. 서버의 백업 보관 개수는 이 폴더에는 적용되지 않습니다.
