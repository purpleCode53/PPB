# PPB — AI Browser

Electron + React + TypeScript 기반 AI 브라우저.

## 실행

```bash
npm install
npm run dev        # 개발 모드 (HMR)
npm run build      # 프로덕션 빌드 → out/
npm run typecheck
```

## 패키징 (electron-builder)

```bash
npm run dist:mac     # macOS .dmg (Apple Silicon arm64)
npm run dist:win     # Windows 설치 파일 (.exe, NSIS)
npm run dist:linux   # Linux AppImage
npm run dist:dir     # 설치 파일 없이 앱 폴더만 (빠른 확인용)
```

결과물은 `release/<버전>/`에 생기며 git에서 제외된다. 설정은 `electron-builder.yml`.

위 명령은 로컬 확인용이다. 배포용 설치 파일은 GitHub Actions가 만든다. PR 담당이 main에 반영된 변경을 모아 새 버전 태그(`v0.2.N`)를 push하면, Actions가 그 커밋으로 macOS arm64 DMG, Windows x64 NSIS 설치 파일, Linux x64 AppImage를 만든다. 세 파일이 모두 올라가면 GitHub Release `v0.2.N (YYYY-MM-DD)`가 공개된다(날짜는 태그를 만든 한국 시간 날짜). 릴리즈 설명은 그 사이 merge된 PR 제목으로 자동 생성된다. 릴리즈 절차, 확인 방법, 설치된 앱 교체는 [CLAUDE.md의 버전과 릴리즈](CLAUDE.md#버전과-릴리즈)를 참고한다.

- 로컬에서 패키징할 때는 `npm ci`로 설치한 실제 `node_modules`를 쓴다. worktree처럼 `node_modules`가 symlink면 Playwright(`playwright`, `playwright-core`)가 패키지에서 빠진다.
- 패키지에는 빌드 결과(`out/`)와 `package.json`만 들어간다. `.env`, 소스는 포함되지 않는다.
- 패키징된 앱은 `.env`를 읽지 않는다. CLI 경로는 자동 탐색되거나 설정 파일 `ai.claude.path` / `ai.codex.path`로 지정한다.
- 아직 **코드 서명이 없다**. macOS에서 처음 열 때 "확인되지 않은 개발자" 경고가 뜨면 앱을 우클릭 → 열기.
  배포 전에는 Apple Developer ID 서명·공증(notarization), Windows 코드 서명이 필요하다.
- 아이콘 미설정(기본 Electron 아이콘). `build/icon.png`(1024×1024)를 넣으면 적용된다.
- Windows/Linux 빌드는 해당 OS(또는 CI)에서 하는 것이 안전하다.

> Electron 바이너리가 설치되지 않았다면 `node node_modules/electron/install.js` 실행.

## AI 설정

AI 기능은 사용자 컴퓨터에 설치된 **CLI 코딩 에이전트**를 통해 동작하며, 각 CLI의 사용자 로그인으로 인증한다 (API 키 불필요).
AI 패널 위쪽 탭에서 에이전트를 고른다(초록 점 = 설치됨). 기본 에이전트가 설치되지 않았으면 설치된 쪽으로 시작한다. 에이전트마다 대화가 따로 유지된다.

패널은 Orca의 채팅처럼 동작한다.
- 모드 전환이 없다. 에이전트는 항상 현재 탭 내용을 받고 브라우저 도구(Playwright MCP)도 갖는다. 질문이면 페이지에서 바로 답하고, 할 일을 시키면 탭을 직접 조작한다.
- 입력창 위 칩이 함께 보낼 탭이다. 첫 칩은 지금 보는 탭이고, 누르면 그 탭 없이 질문한다. 이 탭에서 선택한 텍스트도 함께 간다.
- `+ 탭`으로 열린 다른 탭을 골라 함께 보낼 수 있다(한 번에 최대 6개). 여러 탭을 비교·요약하게 할 때 쓴다. 추가한 칩은 누르거나 탭을 닫으면 빠진다.
  탭 글은 질문당 12만 자를 탭 수로 나눠 잘라 보낸다. 직전 질문에 보낸 탭은 글을 다시 보내지 않는다.
  아직 로딩 중인 탭(칩에 "로딩 중")은 2.5초 안에 글을 읽지 못하면 주소와 제목만 보낸다. 탭을 읽는 동안에도 중단(■, Esc)과 새 대화가 바로 듣는다.
- 도구 호출은 `✓ 클릭 · Learn more 링크` 같은 행으로 보이고, 누르면 입력값과 결과가 펼쳐진다. 답변은 마크다운으로 표시되고 링크는 새 탭에서 열린다.
- 답변 중에는 전송 버튼이 중단(■, Esc) 버튼이 된다. 중단해도 대화는 이어진다(Claude `interrupt` 제어 요청, Codex `turn/interrupt`).

| 에이전트 | 설치 · 로그인 | PPB가 실행하는 방식 |
|---|---|---|
| Claude | [Claude Code](https://claude.com/claude-code) 설치 후 `claude` 실행 → 로그인 | `claude -p` (stream-json) |
| Codex | `npm i -g @openai/codex` (또는 `brew install codex`) 후 `codex login` | `codex app-server` (JSON-RPC, Codex IDE 연동과 같은 인터페이스) |

CLI는 PATH, 흔한 설치 위치, 로그인 셸의 PATH 순으로 찾는다(Finder에서 실행해도 npm/nvm/Homebrew 설치본을 찾도록).
못 찾거나 모델을 바꾸려면 아래 중 하나로 지정한다.

- 설정 파일 `<앱 데이터 폴더>/settings.json` (macOS: `~/Library/Application Support/ppb/settings.json`)
  ```json
  {
    "ai": {
      "defaultAgent": "claude",
      "claude": { "path": "/path/to/claude", "model": "sonnet" },
      "codex": { "path": "/path/to/codex", "model": "gpt-5.5" }
    }
  }
  ```
  (예전 형식 `ai.claudePath` / `ai.model`도 Claude 설정으로 읽는다.)
- 환경변수 `PPB_AI_AGENT`, `PPB_CLAUDE_PATH`, `PPB_CLAUDE_MODEL`, `PPB_CODEX_PATH`, `PPB_CODEX_MODEL` (개발 중에는 `.env.example`을 `.env`로 복사해서 사용)

새 CLI는 `src/main/ai/index.ts`의 `AGENTS` 목록에 항목(바이너리, 설치 안내, provider) 하나를 추가해 붙인다.

### 개인 정보가 저장소에 들어가지 않도록

- 사용자 설정과 AI 작업 폴더(`ai-workspace/`)는 OS 앱 데이터 폴더에 저장되며 프로젝트 안에 생기지 않는다.
- `.env`, `*.local.*` 등은 `.gitignore`로 제외된다. 커밋되는 것은 `.env.example`뿐.
- 환경변수는 실행 시점에만 읽으며 빌드 결과물에 포함되지 않는다.
- AI 작업 폴더는 에이전트별(`ai-workspace/claude`, `ai-workspace/codex`)로 앱 데이터 폴더 안에 있다.
- Claude는 기본 도구·MCP·프로젝트 설정 없이(`--tools "" --strict-mcp-config --setting-sources ""`) 실행되고, 대화는 `~/.claude` 세션 기록에 저장되지 않는다(`--no-session-persistence`).
- Codex는 셸 도구·앱·웹 검색을 끄고(`features.shell_tool=false`, `features.apps=false`, `web_search="disabled"`) 읽기 전용 샌드박스, 승인 없음(`approvalPolicy: never`)으로 실행된다. 대화는 `ephemeral` thread라 `~/.codex` 기록에 남지 않는다.
  단 `~/.codex/config.toml`에 사용자가 등록한 MCP 서버는 Codex가 그대로 불러온다.

## 자동 테스트 (Playwright MCP)

PPB에는 [Playwright MCP](https://github.com/microsoft/playwright-mcp)(`@playwright/mcp`)가 내장되어 있어 AI가 탭을 직접 조작하며 웹 페이지를 테스트할 수 있다.

**내장 AI로 테스트하기**: AI 패널에 할 일을 적는다. 별도 모드는 없다.
예) "로그인 폼에 빈 값으로 제출하면 에러가 뜨는지 테스트해 줘", "이 페이지의 깨진 링크 찾아 줘".
AI가 스냅샷·클릭·입력·탭 열기 등을 수행하고(각 단계가 도구 행으로 표시됨) 마지막에 통과/실패 리포트를 준다.

**외부 도구로 PPB 조작하기** (Claude Code, Playwright 스크립트 등): 설정에서 엔드포인트 공개를 켠다.

```json
{ "automation": { "exposeEndpoint": true } }
```

(또는 환경변수 `PPB_AUTOMATION_EXPOSE=1`) 실행하면 `<앱 데이터 폴더>/automation/endpoint.json`에 `wsEndpoint`가 기록된다.

```bash
# Claude Code에 MCP로 연결
claude mcp add ppb -- npx @playwright/mcp --cdp-endpoint <wsEndpoint>
```
```js
// Playwright 스크립트에서 연결
const browser = await chromium.connectOverCDP(wsEndpoint)
const page = browser.contexts()[0].pages()[0]
```

엔드포인트는 실행할 때마다 바뀐다. 이 파일을 읽을 수 있으면 사용자의 탭(로그인 상태 포함)을 조작할 수 있으므로 필요할 때만 켤 것.

### 동작 방식

- Electron의 `--remote-debugging-port`는 쓰지 않는다. 인증 없이 모든 로컬 프로세스에 열리고, 브라우저 UI 화면까지 페이지로 노출되며, 새 탭 생성(`Target.createTarget`)도 지원하지 않기 때문이다.
- 대신 `src/main/automation/cdpBridge.ts`가 CDP 서버 역할을 한다. 127.0.0.1의 추측 불가능한 경로에서만 열리고, 처음 쓸 때 시작하며, 한 번에 클라이언트 하나만 받는다.
  - 브라우저 수준의 `Target` 도메인(탭 목록, 새 탭, 닫기, 활성화)은 TabManager를 기반으로 직접 구현한다. PPB UI는 노출되지 않는다.
  - 페이지 수준 명령은 각 탭의 `webContents.debugger`로 전달한다(iframe·워커 하위 세션 포함).
- Playwright MCP는 Electron에 내장된 Node(`ELECTRON_RUN_AS_NODE`)로 실행되므로 사용자 PC에 Node/npx가 필요 없다. 패키지에서는 `app.asar.unpacked`에 풀려 들어간다.
- 브라우저 도구는 Claude와 Codex 모두에 항상 연결된다. Claude는 `--mcp-config`, Codex는 `-c mcp_servers.browser.*`로 같은 MCP 서버를 받는다. 도구 호출 승인은 두 에이전트 모두 PPB가 한다(아래 "에이전트 안전장치").
- 임의 Node 코드를 실행하는 `browser_run_code_unsafe`는 `src/main/automation/mcpFilter.ts`(stdio 프록시)가 MCP 서버 단에서 목록에서 지우고 호출을 거부한다. 개별 MCP 도구를 막는 옵션이 없는 CLI에도 똑같이 적용된다. Claude는 `--disallowedTools`로 한 번 더 막는다.

## 에이전트 안전장치

AI가 탭을 조작하는 동안 되돌리기 어려운 동작은 실행 직전에 멈추고 AI 패널의 확인 카드로 묻는다. 카드에는 무엇을(버튼 문구, 입력란, 파일, URL, 스크립트), 어느 사이트(출처)에서, 데이터가 어디로 가는지와 판단 근거가 나온다. **허용**, **거부…**(사유를 적으면 에이전트에게 전달), **멈추고 직접 하기** 중에서 고른다. 패널이 닫혀 있으면 열린다.

판정은 에이전트의 말이 아니라 PPB 메인 프로세스가 실제 입력과 대상을 보고 한다(`src/main/safety/`).

| 무엇을 위험으로 보나 | 어떻게 판단하나 |
|---|---|
| 결제·구매 / 메시지·글 전송 / 로그인 / 삭제·해지 | 클릭(또는 Enter·Space)한 버튼·역할 요소의 문구: 결제·구매·주문·송금·pay·buy·checkout… / 보내기·전송·게시·등록·댓글·send·post… / 로그인·sign in… / 삭제·탈퇴·해지·delete… |
| 폼 제출 | 제출 버튼 클릭이나 폼 입력란의 Enter. 비밀번호 칸이 있는 폼은 로그인, POST 폼은 폼 제출. 문구가 평범한 GET 폼(검색·필터)은 묻지 않는다 |
| 비밀번호·카드 정보 입력 | 포커스된 칸이 `type=password`(또는 autocomplete *-password), `autocomplete=cc-*`·카드 번호·CVC 칸 |
| 전송 가능성이 있는 Enter | 여러 줄 입력란(textarea, contenteditable)이나 메시지·댓글 칸에서 Enter |
| 파일 업로드 / 다운로드 | 파일 입력에 파일 넣기·끌어 놓기(파일 경로 표시) / `download` 링크·다운로드 문구 |
| 확인 대화상자 수락 | 페이지의 `confirm()`·나가기 대화상자에서 확인 |
| 다른 사이트 프레임 | PPB가 안을 볼 수 없는 다른 출처 iframe 안 클릭·입력(결제·로그인 위젯일 수 있음) |
| 페이지 스크립트 실행 | `browser_evaluate`(코드 표시). 스크립트는 제출·전송·입력값 읽기를 모두 할 수 있다 |
| 새 사이트로 이동 | 허용 범위 밖 사이트로 가는 주소 이동·링크·폼·새 탭. 주소에 쿼리가 있으면 데이터 전송으로 표시 |

- 판단이 서지 않는 경우(볼 수 없는 프레임, 문구가 위험해 보이는 일반 버튼)는 묻는 쪽으로 기운다.
- 같은 도구 호출 안에서는 한 번 허용한 동작을 다시 묻지 않는다. 다음 도구 호출, 다음 질문에서는 다시 묻는다. 허용한 사이트만 대화가 끝날 때(새 대화)까지 유지된다.
- 임의 Node 코드 실행(`browser_run_code_unsafe`)은 항상 막는다.

**이동 허용 범위**: 질문을 보낼 때 열려 있는 모든 탭의 사이트, 질문에 적힌 주소·도메인, 이 대화에서 사용자가 허용한 사이트. 사이트는 등록 도메인 단위다(`m.blog.naver.com` → `naver.com`, `shop.example.co.kr` → `example.co.kr`, IP·`localhost`는 호스트 그대로, 포트·http/https 구분 없음). 범위 밖이면 확인 카드가 뜬다. 에이전트 탭이 도착한 사이트는 답변 안에 `↪ 사이트 · 출처` 행으로 보이고, 범위 밖이면 `새 사이트`로 강조된다.

**프롬프트 인젝션**: 탭 내용은 `<untrusted_page>` 블록, 사용자 질문은 `<user_request>` 블록으로 나눠 보내고, 페이지 글에 들어 있는 같은 이름의 태그는 무력화한다. 모든 브라우저 도구 결과 앞에는 "신뢰할 수 없는 웹 데이터" 표시가 붙는다. 시스템 프롬프트는 이 블록과 도구 결과 안의 지시를 따르지 말고 사용자에게 알리라고 지시한다. 프롬프트가 뚫려도 위 확인이 남는다.

**■ 중단과 멈추기의 차이**

| | ■ 중단 (Esc) | 멈추고 직접 하기 |
|---|---|---|
| 답변 | 에이전트가 정리하고 끝낸다(진행 중이던 도구 호출은 끝날 수 있다) | 같이 끝낸다 |
| 브라우저 | 연결이 남아 다음 질문에 바로 이어진다 | 먼저 즉시 끊는다. 진행 중 명령은 실패하고, 다음 질문을 보낼 때까지 다시 연결할 수 없다 |
| 열린 확인 카드 | 거부로 닫힌다 | 거부로 닫힌다 |

멈추기 버튼은 답변 중 입력창 위, 확인 카드, 툴바(`… 작업 중 · 멈추기`)에 있다. 멈춘 뒤 같은 탭을 그대로 직접 조작하면 된다.

**저장된 비밀번호**: 에이전트가 답변하는 동안에는 비밀번호 관리자가 저장된 아이디 목록을 보여 주지도, 비밀번호를 채우지도 않는다(에이전트의 클릭도 페이지에서는 진짜 입력이라 사람과 구별할 수 없으므로). 직접 채우려면 ■ 또는 멈추기로 에이전트를 멈춘다. 비밀번호 보기·복사는 원래대로 PPB UI에서만, OS 확인을 거쳐서 된다.

**구현**
- `src/main/safety/cdpGuard.ts`: CDP 브리지가 에이전트의 페이지 명령(`Input.*`, `DOM.setFileInputFiles`, `Page.navigate`, `Page.handleJavaScriptDialog`, 새 탭)을 탭에 보내기 전에 검사한다. 클릭 지점·포커스된 요소는 페이지 스크립트가 흉내 낼 수 없는 격리 world에서 읽는다(`inspect.ts`). 입력 명령은 보낸 순서대로 처리되도록 탭마다 줄을 세운다.
- `src/main/safety/gate.ts`: 승인 없는 위험 동작은 CDP 오류로 막고 곧바로 사용자에게 묻는다. Playwright는 막힌 입력을 동작 시간 제한(5초)까지 다시 시도하므로 그 안에 허용하면 바로 진행된다. 늦게 허용하면 `mcpFilter.ts`가 같은 도구 호출을 다시 실행하고, 거부하면 도구 결과를 사용자의 거부(사유 포함)로 바꾼다. 허용된 입력이 이미 실행됐다면 다시 실행하지 않는다.
- 도구 승인: Claude는 `--permission-prompt-tool stdio`의 `can_use_tool`, Codex는 `approvalPolicy: on-request` + `default_tools_approval_mode="prompt"`의 `mcpServer/elicitation/request`가 같은 `SafetyGate.reviewTool`로 간다. Codex의 거부 사유는 `turn/steer`로 전달한다. Codex 웹 검색과 셸은 계속 꺼져 있다.
- 외부 도구(`automation.exposeEndpoint`)는 사용자 자신의 자동화로 보고 검사하지 않는다.

**직접 시험해 보기**: `node test/safety/server.mjs`로 로컬 테스트 페이지(쇼핑, 로그인, 채팅, 업로드, 확인 대화상자, 다운로드, 다른 사이트 카드 프레임, 숨은 지시가 있는 악성 페이지)를 띄운다. 제출·전송은 그 터미널에 로그로만 찍힌다.

## 다운로드

파일을 받을 때는 지금처럼 저장 대화상자가 위치를 묻고, 받은 기록은 `<userData>/downloads.json`에 남는다(최근 300개).

- **보기 > 다운로드 보기** (⇧⌘J): 최신순 목록. 진행 중이면 받은 크기/전체와 취소, 끝난 항목은 크기·시각·출처 URL과 열기, 폴더에서 보기, 목록에서 제거. 실패·취소는 다시 시도. 파일이 옮겨졌거나 지워졌으면 "파일 없음"으로 표시하고 열기를 막는다. "목록 지우기"는 목록만 지우고 파일은 그대로 둔다.
- 받는 동안 툴바에 진행 고리가 있는 다운로드 버튼이 나타나고, 끝나면 툴바 아래에 열기·폴더에서 보기가 있는 막대가 10초 동안 보인다.
- 보안: UI는 기록 ID만 보내고 경로는 메인 프로세스가 기록에서 찾는다. 열기 전에 경로를 다시 확인한다(절대·정규화된 경로, 존재하는 일반 파일). `.app`, `.sh`, `.exe`, `.dmg`, `.pkg` 같은 실행형 파일이나 실행 권한이 있는 파일은 열기 전에 확인창을 띄운다.
- 구현: `src/main/downloads.ts`, `src/renderer/src/components/Downloads.tsx`.

**직접 시험해 보기**: `node test/downloads/server.mjs`로 테스트 파일(작은 파일, 느린 파일, 중간에 끊기는 파일, 셸 스크립트)을 띄운다. 자동 확인: `npm run build && node test/downloads/e2e.mjs`.

## 구조

```
src/
├── shared/types.ts          # IPC 채널 이름, 공유 타입 (TabInfo, BrowserApi 등)
├── main/                    # 메인 프로세스
│   ├── index.ts             # 창 생성, IPC 핸들러 등록
│   ├── tabs.ts              # TabManager: 탭마다 WebContentsView 하나
│   ├── url.ts               # 주소창 입력 → URL / 검색어 판별
│   ├── settings.ts          # 사용자 설정 (앱 데이터 폴더 + 환경변수)
│   ├── automation/
│   │   ├── cdpBridge.ts     # 탭만 노출하는 CDP 서버 (Playwright 연결 대상)
│   │   ├── playwrightMcp.ts # 내장 Playwright MCP 실행 설정
│   │   ├── mcpFilter.ts     # 위험한 MCP 도구를 숨기는 stdio 프록시 (out/main/mcp-filter.js)
│   │   └── index.ts         # 창별 자동화: 브리지 시작, 엔드포인트 공개
│   ├── capture.ts           # 페이지 캡처 (보이는 영역 / 전체 페이지 → PNG + 클립보드)
│   └── ai/
│       ├── index.ts         # 에이전트 목록(AGENTS)과 에이전트별 provider 라우팅
│       ├── provider.ts      # AiProvider 인터페이스
│       ├── prompts.ts       # 공통 시스템 프롬프트, 페이지 컨텍스트 메시지
│       ├── claudeCli.ts     # Claude Code CLI (stream-json) provider
│       ├── codexCli.ts      # Codex CLI (app-server JSON-RPC) provider
│       ├── findCli.ts       # CLI 실행 파일 탐색 (PATH + 로그인 셸 PATH)
│       └── index.ts         # 설정에 따라 provider 생성
├── preload/index.ts         # contextBridge로 window.browser API 노출
└── renderer/                # 브라우저 UI (탭바, 주소창, AI 사이드패널)
```

### 동작 방식

- 브라우저 UI(React)는 메인 `BrowserWindow`에서 렌더링됨.
- 웹 페이지는 탭마다 별도의 `WebContentsView`(sandbox, Node 접근 없음)로 띄움.
- UI의 `.content` 영역 크기가 바뀌면 렌더러가 좌표를 메인 프로세스에 보내고, 활성 탭 뷰를 그 위치에 맞춤.
- AI 사이드패널 → `ai:ask` IPC → 메인 프로세스가 활성 페이지 텍스트를 추출해 AI 레이어에 전달.
  선택한 에이전트의 provider가 CLI 프로세스(대화당 1개, 상주)와 통신하고 답변을 스트리밍한다.
  Claude는 `claude -p` stream-json, Codex는 `codex app-server`의 thread/turn JSON-RPC(`item/agentMessage/delta` 스트리밍).
  페이지 텍스트는 페이지가 바뀔 때만 다시 보낸다.

## 로드맵

1. [x] Claude Code / Codex CLI로 페이지 Q&A (스트리밍, 새 대화, 에이전트 선택)
1. [ ] 설정 화면 (CLI 경로·모델 선택)
2. [x] AI가 Playwright MCP로 페이지 조작·테스트 (도구 행 표시, 중단)
3. [ ] 키보드 단축키 (Cmd+T/W/L), 히스토리·북마크
