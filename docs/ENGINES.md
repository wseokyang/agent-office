# 실행 엔진과 실시간 연동

기존 OpenCode를 그대로 사용하면서 Open WebUI와 Hermes Agent를 한 브리지에 연결할 수 있다. 각 현장은 별도의 사무실, 직원, 마스코트, 대화 기록을 갖는다. 선택을 바꾸면 이 탭에서 보는 현장과 새 질문을 보낼 곳이 바뀐다. 이미 실행 중인 질문과 다른 탭의 선택은 유지된다.

| 목적 | 브리지 설정 | 원래 플랫폼 설정 |
|---|---|---|
| OpenCode 대화 관찰 | 기존 `AGENT_OFFICE_OPENCODE_URL` 등 유지 | 기존 OpenCode 서버 |
| Open WebUI에서 질문할 때 직원 이동 | `AGENT_OFFICE_OPENWEBUI_EVENT_KEY` | 같은 수신 키, 브리지 주소, 모델에 연결한 필터 |
| Hermes에서 질문할 때 직원 이동 | `AGENT_OFFICE_HERMES_EVENT_KEY` | 같은 수신 키, 브리지 주소, 활성 플러그인 |
| Agent Office에서 직접 질문 | 관리자 암호, 플랫폼 주소와 인증 정보, 필요 시 모델 ID | 해당 API와 모델 사용 권한 |

외부 질문을 관찰하는 데에는 플랫폼의 모델 API 키가 필요 없다. 플랫폼 관리자가 아래 연동을 설치할 수 있어야 한다. API 주소만 설정하면 현장에서 직접 보낸 질문만 표시된다.

## 1. 브리지 준비

Node.js 22.18 이상을 사용한다. 저장소를 처음 설치하면 루트에서 `npm ci`를 실행한다. 이미 의존성을 설치한 작업 환경에서는 `npm run build`로 이번 변경을 반영한다. 이 저장소의 `npm start`는 실행한 셸의 환경을 읽는다. `.env.example`은 변수 목록이며 자동으로 읽히지 않는다.

1. 관찰할 플랫폼마다 독립된 임의 수신 키를 준비한다. 공백 없는 ASCII 문자 16~512자를 허용한다. 32바이트의 무작위 값을 16진수로 인코딩하는 방식을 권장한다. 브리지 관리자 암호나 API 키와 분리한다.
2. 조직의 비밀 관리 도구로 브리지와 해당 플랫폼 프로세스 양쪽에 같은 이름과 값의 수신 키를 제공한다. Open WebUI에는 Open WebUI 키만, Hermes에는 Hermes 키만 준다. 키를 필터 코드, 채팅, 브라우저 주소, 명령행 인수나 저장소에 적지 않는다.
3. `AGENT_OFFICE_ENGINE`에 첫 화면을 지정한다. 기본은 `opencode`이며 `--engine` 인수가 우선한다. 수신 키나 직접 질문용 주소를 설정한 엔진은 언제든 전환할 수 있다. OpenCode를 함께 쓸 때는 그 서버 주소를 유지한다. 외부 엔진만 사용할 때는 OpenCode 주소와 프로젝트 경로를 비워 둔다.

```sh
# 사용할 수신 키는 서비스 환경에서 미리 제공한다.
npm start -- --engine openwebui
```

Hermes로 시작하려면 마지막 인수를 `hermes`로 바꾼다. Windows PowerShell에서도 같은 명령을 사용한다. 세 플랫폼을 함께 운영하는 경우에는 브리지를 한 번만 실행한다.

| 현장 | 기본 로컬 주소 |
|---|---|
| OpenCode 기본 프로젝트 | `http://127.0.0.1:8969/p/default/` |
| Open WebUI | `http://127.0.0.1:8969/p/openwebui/` |
| Hermes | `http://127.0.0.1:8969/p/hermes/` |

**실행 엔진 선택 → 연결 방법 및 설치 파일**에서 필요한 파일을 내려받을 수 있다. 설치 묶음을 사용한다면 압축을 푼 폴더의 `integrations/` 아래에 같은 파일이 있다.

## 2. Open WebUI에서 질문받기

1. **Open WebUI 백엔드**의 실행 환경에 `AGENT_OFFICE_OPENWEBUI_EVENT_KEY`와 `AGENT_OFFICE_BRIDGE_URL`을 지정한다. 브리지와 같은 호스트의 같은 네트워크에서 실행한다면 주소의 기본값은 `http://127.0.0.1:8969`다. 서버 환경을 변경한 경우 해당 백엔드에 반영한다.
2. 관리자 패널의 **함수(Functions)** 에서 새 함수를 만든다. [agent_office.py](../integrations/openwebui/agent_office.py) 전체를 붙여 넣고 저장한 뒤 활성화한다. 이 파일은 Python 표준 라이브러리만 사용한다.
3. 워크스페이스에서 대상 모델을 편집하고 **필터(Filters)** 에 이 함수를 연결한다. 처음에는 테스트 모델 하나에만 연결하는 것을 권장한다. 전역 필터로 지정하면 해당 필터가 적용되는 다른 모델의 활동도 수신할 수 있다.
4. Agent Office의 Open WebUI 현장을 열고 원래 **Open WebUI 채팅창**에서 그 모델로 새 질문을 보낸다. 질문 접수와 담당 직원 이동이 먼저 나타난다. 첫 답변 조각과 종료 시점에는 상태가 바뀐다.

[Open WebUI 필터](https://docs.openwebui.com/features/extensibility/plugin/functions/filter/)의 `inlet`에서 접수를 알린다. `stream`에서 첫 텍스트나 오류를 확인하고 `request`와 `outlet`에서 해당 질문의 확인된 도구 결과와 종료 상태를 보낸다. 호출 제안만 있는 도구는 집계하지 않는다. 결과 시각만 아는 도구는 소요 시간을 비워 둔다. 일반 도구 호출은 직원 간 업무 위임으로 표시하지 않는다.

기본 대상은 대화 ID와 메시지 ID가 있는 실제 채팅이다. 제목 생성 같은 내부 작업, ID가 없는 단순 API 호출, 브리지가 보낸 직접 질문은 제외한다. 모델, 필터 순서, 스트리밍 방식에 따라 일부 중간 상태가 없을 수 있다.

## 3. Hermes Agent에서 질문받기

1. 실제로 질문을 받는 Hermes CLI 또는 Gateway의 환경에 `AGENT_OFFICE_HERMES_EVENT_KEY`와 `AGENT_OFFICE_BRIDGE_URL`을 설정한다.
2. [agent-office 폴더](../integrations/hermes/agent-office/)를 사용할 프로필의 `$HERMES_HOME/plugins/` 아래에 복사한다. 기본 경로는 `~/.hermes/plugins/agent-office/`다. 그 폴더에 `plugin.yaml`과 `__init__.py`가 바로 있어야 한다.
3. 같은 프로필로 `hermes plugins enable agent-office`를 실행한다. 기존 CLI는 새로 열고, Gateway를 쓰는 경우 해당 프로세스에만 설정을 반영한다. 이미 플러그인 허용 목록을 관리한다면 기존 목록에 `agent-office`를 추가한다.
4. Agent Office의 Hermes 현장을 열고 원래 Hermes에 질문한다. [Hermes 훅](https://hermesagent.com/docs/developer-guide/observer-hooks)의 `pre_llm_call`에서 질문 접수를 알린다. 도구 실행과 위임이 실제로 발생하면 시작·종료와 자식 세션의 업무를 이어서 표시한다. 직원은 질문에서 관찰한 역할을 맡으며 Hermes 계정을 새로 만들지 않는다.

등록 경로와 활성화 방법은 [Hermes 플러그인 안내](https://hermesagent.com/docs/developer-guide/plugins/)를 참고한다. 플러그인으로 외부 질문만 관찰할 때는 Hermes API Server를 켤 필요가 없다.

## 4. 범위와 연결 확인

| 플랫폼 쪽 선택 변수 | 값과 동작 |
|---|---|
| `AGENT_OFFICE_OPENWEBUI_USERS` | 허용할 Open WebUI 사용자 ID를 쉼표로 구분한다. |
| `AGENT_OFFICE_HERMES_USERS` | 허용할 Hermes 발신자 ID를 쉼표로 구분한다. 발신자 ID가 없는 CLI는 목록을 지정하면 제외된다. |
| `AGENT_OFFICE_OPENWEBUI_PART` 또는 `AGENT_OFFICE_HERMES_PART` | 접수할 파트 ID를 지정한다. 기본값은 `cpkg`이고 `spkg`도 제공한다. 새로 만든 파트 ID를 지정할 수 있다. 해당 파트가 사라지면 사무실 기본 파트를 쓴다. |

허용 목록을 비우면 해당 필터나 플러그인에 들어온 모든 일반 질문을 관찰한다. 관찰용 이벤트는 질문 원문을 읽어 파트를 분류하지 않는다. 각 플랫폼에 지정한 파트가 먼저 움직인다.

- 모델 호출 없이 네트워크와 인증을 먼저 점검하려면 [check.py](../integrations/check.py)를 내려받아 실제 플랫폼과 같은 실행 환경에서 `python check.py openwebui` 또는 `python check.py hermes`를 실행한다. 이 신호는 최근 수신 시각만 갱신한다. 필터나 플러그인 활성화는 실제 질문을 한 번 보내 확인한다.
- **실행 엔진 선택 → 상태 새로고침**에서 최근 수신 시각과 직접 질문 설정 여부를 확인한다. 현장 연결 표시는 브라우저와 브리지의 연결 상태다. 원래 플랫폼과의 통신은 최근 수신 시각과 실제 테스트 질문으로 확인한다.
- **새 질문 따라가기**가 켜져 있으면 외부 질문으로 화면이 전환된다. 직접 질문을 작성하거나 이전 대화를 선택하면 내용을 유지한다. 자동 카메라를 끄거나 직접 지도를 조작하면 현재 시점을 유지한다. 모바일은 외부 엔진의 3D 현장을 먼저 연다.
- 각 플랫폼 프로세스에서 브리지에 접속할 수 있어야 한다. 다른 호스트나 컨테이너의 `127.0.0.1`은 그 환경 자신을 가리킨다. 조직에서 승인한 내부 HTTPS 주소를 사용하고 서비스에서 인증서를 신뢰하도록 구성한다. 리디렉션 없는 주소를 사용한다.
- 프록시는 플랫폼에서 오는 `POST /api/engines/openwebui/events`와 `POST /api/engines/hermes/events`의 Authorization 헤더를 유지해야 한다. 브라우저가 구독하는 `/api/projects/<엔진>/stream`의 SSE 응답 버퍼링은 끈다. 이벤트는 질문마다 즉시 전송한다. 연결이 끊긴 동안 놓친 외부 질문의 원문을 나중에 수집하지 않는다.
- Docker Compose에서는 `bridge` 서비스의 환경을 설정하고 이미지에 새 파일을 반영한다. Compose의 기본값은 호스트 네트워크다. 외부 엔진 상태는 `engines` 볼륨에 보관한다. UID를 변경한다면 해당 사용자에게 볼륨 쓰기 권한이 있는지 확인한다.

## 5. 현장에서 직접 질문하기

브리지에 `AGENT_OFFICE_ADMIN_PASSWORD`와 필요한 항목을 제공한다. 회사 계정 정책에 맞는 최소 권한의 서비스 인증을 사용한다. URL에는 API 경로나 인증 문자열을 붙이지 않는다.

| 브리지 변수 | 용도 |
|---|---|
| `AGENT_OFFICE_OPENWEBUI_URL` | Open WebUI 서버 기본 주소 |
| `AGENT_OFFICE_OPENWEBUI_MODEL` | 해당 계정이 사용할 수 있는 정확한 모델 ID. 주소를 지정할 때 필수 |
| `AGENT_OFFICE_OPENWEBUI_API_KEY` | Open WebUI의 API 인증이 필요한 경우 사용 |
| `AGENT_OFFICE_HERMES_URL` | Hermes API Server 기본 주소. 예를 들어 `http://127.0.0.1:8642` |
| `AGENT_OFFICE_HERMES_API_KEY` | Hermes API Server에서 발급한 접근 키 |
| `AGENT_OFFICE_HERMES_MODEL` | 선택할 모델 ID. 비우면 서버 기본 모델 사용 |

현장에 **새 대화**가 생긴다. 첫 전송 때 관리자로 로그인한다. 외부에서 관찰한 대화는 원래 플랫폼에서 이어 간다. 현장에서 새로 만든 대화는 해당 플랫폼의 서비스 계정으로 전송되므로 개별 사용자의 기존 채팅 목록과 동기화되지 않는다.

- [Open WebUI 채팅 API](https://docs.openwebui.com/reference/api/completions/)에 `/api/chat/completions`로 최근 메시지 최대 40개와 새 질문을 보낸다. 스트림이 끊기면 성공으로 기록하지 않는다.
- [Hermes Runs API](https://hermesagent.com/docs/user-guide/features/api-server)에 `/v1/runs`로 요청하고 반환된 실행의 이벤트를 구독한다. 후속 질문은 동일 세션을 사용한다. 중단할 때는 원격 중단도 요청한다. 도구 승인이 필요한 작업은 Hermes에서 직접 진행한다. 브리지가 권한을 대신 승인하지 않는다.
- 현장에서는 질문 직후 움직이고 답변이 도착하면 최종 텍스트를 표시한다. 관찰 플러그인과 직접 연결을 동시에 사용해도 브리지가 보낸 동일한 질문을 두 번 접수하지 않는다.

## 보관과 장애 처리

- 외부 관찰 이벤트에는 플랫폼별로 가명 처리한 대화·질문·작업 식별자, 상태, 파트 ID, 도구 이름, 상하위 관계만 담는다. 원래 사용자 ID, 질문, 응답, 도구 인수와 결과 내용은 보내지 않는다. 누구나 화면을 볼 수 있는 환경에서는 활동 시각과 도구 이름의 노출도 고려한다.
- 외부 엔진의 **공개 범위 → 대화 공개** 기본값은 비공개다. 직접 질문은 관리자용 메모리에 최근 100개 대화까지, 대화당 메시지 최대 60개 및 120만 자 범위로 보관한다. 본문 공개를 켜면 이후의 직접 질문과 답변이 공유 기록에 포함될 수 있다. 원래 플랫폼에 저장되는 내용은 해당 플랫폼 정책을 따른다.
- **관리자 설정 → 애니메이션**에서 이 엔진에 실제로 관찰된 도구의 동작과 장소를 지정할 수 있다. 이 설정과 직원 배치는 현장에만 적용된다. 플랫폼의 도구 목록이나 실행 권한은 바뀌지 않는다.
- 브리지를 재시작하면 현장에서 만들었던 대화는 보관 기록만 남아 읽기 전용이 된다. 브리지의 사무실과 활동 기록은 `AGENT_OFFICE_STATE_DIR` 또는 기본 상태 폴더의 `engines/<엔진>/<주소 해시>/`에 분리한다. 주소를 바꾸거나 수신 전용에서 직접 연결로 바꾸면 새 범위가 열린다. 기존 범위는 보존된다. `npm run demo`의 상태는 임시 폴더에 저장한다.
- 연동이 실패해도 원래 플랫폼의 대화는 계속된다. 완료 훅이 누락되면 마지막 수신 후 15분에 현장의 진행 표시를 실패로 정리한다. 현장에서 보낸 질문의 최대 대기 시간은 14분이다. 실제 플랫폼의 실행 상태는 원래 화면에서 확인한다.
- 수신 문제가 있으면 대상 모델의 필터와 사용 중인 Hermes 프로필, 허용 목록, 양쪽 키 일치, 브리지 주소를 차례로 확인한다. 브리지의 수신 경로는 인증 실패 시 HTTP 401, 잘못된 형식은 422, 접수 없이 중간 이벤트만 도착하면 409를 반환한다. 일시적으로 관찰을 중단하려면 해당 필터나 플러그인만 비활성화한다.

## 검증

Open WebUI 0.14.0의 실제 채팅 화면과 Hermes Agent 1.0.0의 에이전트 및 API Server를 로컬 모의 모델에 연결해 확인했다. 테스트 모델의 응답을 보류하고 먼저 질문 접수와 3D 직원의 걷기 상태를 확인한 뒤 결과를 반환했다. 배포 환경에서는 다른 버전, 사용자 지정 필터, 대기열 및 프록시 조건에 따라 처리 시점이 달라진다.

저장소의 회귀 테스트는 `node scripts/test.mjs files apps/bridge/test/engines.test.mjs apps/web/test/engines-browser.test.mjs`로 실행한다. Python 연동 파일 테스트에는 Python 3.9 이상, 브라우저 테스트에는 저장소의 OpenCode 테스트 환경과 Chromium이 필요하다.
