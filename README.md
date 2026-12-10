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
- 브라우저 도구는 Claude와 Codex 모두에 항상 연결된다. Claude는 `--mcp-config`, Codex는 `-c mcp_servers.browser.*`로 같은 MCP 서버를 받는다(Codex에서는 이 서버의 도구만 `default_tools_approval_mode="approve"`로 사전 승인).
- 임의 Node 코드를 실행하는 `browser_run_code_unsafe`는 `src/main/automation/mcpFilter.ts`(stdio 프록시)가 MCP 서버 단에서 목록에서 지우고 호출을 거부한다. 개별 MCP 도구를 막는 옵션이 없는 CLI에도 똑같이 적용된다. Claude는 `--disallowedTools`로 한 번 더 막는다.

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
