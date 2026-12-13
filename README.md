# PPB — AI Browser

PPB는 Electron, React, TypeScript로 만든 데스크톱 AI 브라우저다. AI 패널에서 현재 페이지에 대해 질문하고, Claude Code나 Codex로 열린 탭을 비교하거나 웹 페이지를 조작·테스트할 수 있다.

## 목차

- [다운로드 및 설치](#다운로드-및-설치)
- [AI 시작하기](#ai-시작하기)
- [주요 기능](#주요-기능)
- [설계 및 기술 스펙](#설계-및-기술-스펙)
- [프로젝트 구조](#프로젝트-구조)
- [최근 릴리즈](#최근-릴리즈)
- [AI 연결 설정](#ai-연결-설정)
- [개발 및 기여](#개발-및-기여)

## 다운로드 및 설치

[GitHub Releases의 최신 버전](https://github.com/purpleCode53/PPB/releases/latest)에서 사용하는 플랫폼에 맞는 파일을 받는다. 다음 파일명과 기능은 [v0.2.4 릴리즈](https://github.com/purpleCode53/PPB/releases/tag/v0.2.4) 기준이다.

| 플랫폼 | Assets 파일 | 설치 및 실행 |
|---|---|---|
| macOS (Apple Silicon, arm64) | `PPB-0.2.4-arm64.dmg` | DMG를 열고 PPB를 응용 프로그램 폴더로 옮긴 뒤 실행한다. |
| Windows (x64) | `PPB-0.2.4-setup.exe` | 설치 파일을 실행하고 안내에 따라 설치한 뒤 PPB를 연다. |
| Linux (x64) | `PPB-0.2.4.AppImage` | 다운로드한 파일에 실행 권한을 준 뒤 실행한다. |

Linux에서는 파일을 다운로드한 폴더에서 다음 명령을 실행한다. 다른 버전을 받았다면 파일명을 바꾼다.

```bash
chmod +x PPB-0.2.4.AppImage
./PPB-0.2.4.AppImage
```

macOS용 PPB는 서명·공증 없이 배포된다. 공식 릴리즈에서 받은 앱이 확인되지 않은 개발자 경고로 차단되면, 한 번 열기를 시도한 뒤 **시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기**에서 해당 앱을 허용한다. [Apple의 앱 열기 안내](https://support.apple.com/ko-kr/102445)

## AI 시작하기

1. 사용할 CLI 하나를 설치하고 터미널에서 로그인한다. PPB는 CLI 로그인으로 연결하므로 PPB에 API 키를 입력할 필요가 없다.
   - **Claude Code**는 [설치 안내](https://code.claude.com/docs/en/overview)를 따라 설치한 뒤 `claude`를 실행해 로그인한다.
   - **Codex**는 `npm i -g @openai/codex`로 설치한 뒤 `codex login`을 실행한다. [Codex CLI 안내](https://developers.openai.com/codex/cli/)
2. PPB에서 웹 페이지를 열고 툴바의 **AI 패널** 버튼을 누른다. 입력창 위의 Claude·Codex 탭에서 사용할 에이전트를 고른다. 초록 점은 CLI가 설치되어 있다는 표시다.
3. 입력창에 “이 페이지의 핵심 내용을 세 줄로 요약해 줘”처럼 질문을 보낸다. 현재 탭은 기본으로 포함되고, 페이지에서 선택한 텍스트도 함께 전달된다. 질문에서 탭을 빼려면 입력창 위의 해당 탭 칩을 누른다.

## 주요 기능

[공개 버전 v0.2.4](https://github.com/purpleCode53/PPB/releases/tag/v0.2.4) 기준이다.

- **AI 모델** · AI 패널이나 보기 › AI 모델…에서 계정이 쓸 수 있는 모델을 고른다.
- **모든 탭 보기** · `⇧⌘\`(Windows·Linux는 `Ctrl+Shift+\`)로 최대 12개 탭을 실시간으로 보고 조작한다.
- **여러 탭 비교** · `+ 탭`으로 열린 탭을 골라 최대 6개 탭을 한 질문에 보낸다. Claude와 Codex는 각자 대화를 유지한다.
- **페이지 조작과 테스트** · AI 패널에서 페이지 내 작업을 요청하면 내장 [Playwright MCP](https://github.com/microsoft/playwright-mcp)가 탭을 조작하고, 패널에 도구 실행 내역이 표시된다. 결제·전송·로그인 등 위험하다고 판단한 동작은 확인 카드에서 승인 여부를 묻는다. **■ 중단** 또는 `Esc`로 답변을 중단하거나, **멈추고 직접 하기**로 브라우저 조작을 즉시 끊고 직접 이어서 할 수 있다.
- **캡처와 반복 지시** · 페이지 캡처를 AI 질문에 첨부하거나, 자주 쓰는 지시를 `/` 명령으로 저장해 다시 쓴다.
- **북마크와 고정 탭** · 북마크를 끌어 순서를 바꾸고, 우클릭 메뉴에서 폴더를 만들거나 북마크를 폴더로 옮길 수 있다. 자주 쓰는 탭은 고정할 수 있다.
- **비밀번호 관리** · 로그인 정보를 저장하거나 채우고, 비밀번호 관리 화면에서 확인할 수 있다.
- **방문 기록** · **방문 기록 > 전체 방문 기록 보기**(macOS `Cmd+Y`, Windows·Linux `Ctrl+H`)에서 날짜별로 방문 기록을 보거나 검색하고 삭제할 수 있다.
- **다운로드 기록** · **보기 > 다운로드 보기**(macOS `⇧⌘J`, Windows·Linux `Ctrl+Shift+J`)에서 받은 파일을 열거나 **폴더에서 보기**로 위치를 확인할 수 있다.
- **AI 번역** · 툴바의 번역 버튼으로 페이지를 번역하거나, 문장을 선택한 뒤 우클릭 메뉴의 **선택한 내용 번역**으로 번역할 수 있다.
- **시크릿 창** · **파일 > 새 시크릿 창**(macOS `Cmd+Shift+N`, Windows·Linux `Ctrl+Shift+N`)에서 창별로 브라우징 데이터를 격리한다.
- **AI 패널 배치** · 패널의 위치 버튼을 끌거나 클릭해 왼쪽·오른쪽·위·아래에 배치할 수 있다.
- **테마** · **보기 > 테마…**에서 라이트·다크 테마를 전환하고 사용자 색상을 설정할 수 있다.
- **언어** · **보기 > 언어**에서 한국어·English를 바꿀 수 있다. 처음에는 OS의 선호 언어 목록에서 PPB가 지원하는 첫 언어를 따르고(지원하지 않는 언어뿐이면 영어), 고른 언어는 `settings.json`에 저장되어 그 뒤로 우선한다.

### 다운로드 기록

파일을 받을 때는 지금처럼 저장 대화상자가 위치를 묻고, 받은 기록은 `<userData>/downloads.json`에 남는다(최근 300개).

- **보기 > 다운로드 보기** (⇧⌘J): 최신순 목록. 진행 중이면 받은 크기/전체와 취소, 끝난 항목은 크기·시각·출처 URL과 열기, 폴더에서 보기, 목록에서 제거. 실패·취소는 다시 시도. 파일이 옮겨졌거나 지워졌으면 "파일 없음"으로 표시하고 열기를 막는다. "목록 지우기"는 목록만 지우고 파일은 그대로 둔다.
- 받는 동안 툴바에 진행 고리가 있는 다운로드 버튼이 나타나고, 끝나면 툴바 아래에 열기·폴더에서 보기가 있는 막대가 10초 동안 보인다.
- 보안: UI는 기록 ID만 보내고 경로는 메인 프로세스가 기록에서 찾는다. 열기 전에 경로를 다시 확인한다(절대·정규화된 경로, 존재하는 일반 파일). `.app`, `.sh`, `.exe`, `.dmg`, `.pkg` 같은 실행형 파일이나 실행 권한이 있는 파일은 열기 전에 확인창을 띄운다.
- 구현: `src/main/downloads.ts`, `src/renderer/src/components/Downloads.tsx`.

**직접 시험해 보기** · `node test/downloads/server.mjs`로 테스트 파일(작은 파일, 느린 파일, 중간에 끊기는 파일, 셸 스크립트)을 띄운다. 자동 확인: `npm run build && node test/downloads/e2e.mjs`.

## 설계 및 기술 스펙

- **창과 탭** · React 브라우저 UI는 Electron의 `BrowserWindow`에서 실행된다. 웹 페이지는 탭마다 별도 `WebContentsView`에 띄우며, 탭에서 샌드박스와 컨텍스트 격리를 켜고 Node.js 접근을 끈다.
- **프로세스 통신** · 렌더러는 preload가 `contextBridge`로 공개한 `window.browser`를 통해 메인 프로세스와 IPC로 통신한다. 메인 프로세스는 탭과 설정을 관리하고 AI가 사용할 페이지 컨텍스트를 추출한다.
- **AI 연결** · Claude Code는 `claude -p`의 stream-json, Codex는 `codex app-server`의 표준 입출력 JSON-RPC로 연결한다. 메인 프로세스가 CLI 응답을 AI 패널에 스트리밍한다.
- **탭 조작** · 내장 Playwright MCP는 CDP 브리지를 통해 탭과 통신한다. 메인 프로세스에서 위험하다고 판단한 조작은 패널의 확인 카드를 거친다.

| 용도 | 기술 |
|---|---|
| 데스크톱 런타임과 UI | Electron 45, React 19 |
| 언어와 빌드 | TypeScript 6, Vite 8, electron-vite 6 |
| 브라우저 자동화 | Playwright MCP 0.0.86 |
| 패키징 | electron-builder 26, GitHub Actions의 Node.js 24 |

정확한 의존성 버전은 [package-lock.json](package-lock.json), 플랫폼별 빌드 설정은 [릴리즈 워크플로](.github/workflows/release.yml)에서 확인할 수 있다.

## 프로젝트 구조

| 경로 | 역할 |
|---|---|
| [`src/main/index.ts`](src/main/index.ts), [`src/main/tabs.ts`](src/main/tabs.ts) | 메인 프로세스 진입점, 창과 탭 관리 |
| [`src/main/ai/`](src/main/ai) | AI 에이전트 선택, CLI 연결과 응답 스트리밍 |
| [`src/main/automation/`](src/main/automation), [`src/main/safety/`](src/main/safety) | Playwright MCP, CDP 브리지와 위험 동작 확인 |
| [`src/main/bookmarks.ts`](src/main/bookmarks.ts), [`src/main/history.ts`](src/main/history.ts), [`src/main/downloads.ts`](src/main/downloads.ts) | 북마크와 폴더, 방문 기록, 다운로드 기록 관리 |
| [`src/main/incognito.ts`](src/main/incognito.ts), [`src/main/passwords.ts`](src/main/passwords.ts) | 시크릿 세션 격리, 비밀번호 저장과 채우기 |
| [`src/main/translate/`](src/main/translate) | 페이지 언어 감지, AI 번역과 원문 복원 |
| [`src/main/theme.ts`](src/main/theme.ts), [`theme.css`](src/renderer/src/theme.css), [`theme-dialog.css`](src/renderer/src/theme-dialog.css) | 테마 설정 저장, UI 색상과 설정 대화상자 스타일 |
| [`src/shared/history.ts`](src/shared/history.ts), [`downloads.ts`](src/shared/downloads.ts), [`translate.ts`](src/shared/translate.ts), [`theme.ts`](src/shared/theme.ts) | 방문 기록, 다운로드, 번역, 테마의 공유 타입 |
| [`src/preload/`](src/preload), [`src/shared/types.ts`](src/shared/types.ts) | 렌더러에 공개하는 API, 공유 타입과 IPC 채널 |
| [`src/renderer/src/`](src/renderer/src) | 탭바, 주소창, AI 패널 등 React UI |
| [`test/safety/server.mjs`](test/safety/server.mjs) | 사이트 조작 확인용 로컬 테스트 페이지 |

## 최근 릴리즈

### [v0.2.4](https://github.com/purpleCode53/PPB/releases/tag/v0.2.4) (2026-12-13 KST)

- 보기 › 언어에서 앱 화면을 한국어 또는 영어로 전환할 수 있고, `PPB_LANGUAGE`로 언어를 고정할 수 있다. [#41](https://github.com/purpleCode53/PPB/pull/41)
- 저장된 언어 선택이 없으면 OS의 선호 언어 목록에서 처음으로 지원되는 언어를 사용하며, 지원 언어가 없으면 영어로 시작한다. 새 언어 추가 방법은 README의 개발 안내에 있다. [#43](https://github.com/purpleCode53/PPB/pull/43)
- AI 패널과 보기 › AI 모델…에서 진행 중인 대화의 Claude·Codex 모델을 다음 메시지부터 바꿀 수 있고, 환경변수로 모델을 고정할 수 있다. [#39](https://github.com/purpleCode53/PPB/pull/39)
- 로그인한 계정에서 선택할 수 있는 모델을 버전과 함께 표시한다(예: Opus 5.5 · claude-opus-5-5). 조회 중이거나, 조회 실패·미로그인 상태이거나, CLI를 찾지 못하면 기본값만 표시한다. 목록을 다시 조회할 수 있고, 계정이 거부한 모델은 목록에서 제외된다. [#44](https://github.com/purpleCode53/PPB/pull/44)
- 모든 탭 보기(`⇧⌘\`, Windows·Linux는 `Ctrl+Shift+\`)에서 탭의 축소 화면을 실시간으로 보고 조작할 수 있다. 최대 12개가 실시간으로 표시되고 나머지는 스냅샷으로 표시된다. [#42](https://github.com/purpleCode53/PPB/pull/42)
- Claude와 Codex를 고르는 탭이 채팅 입력창 위로 이동했다. [#37](https://github.com/purpleCode53/PPB/pull/37)
- AI 패널을 끌 때 실제로 붙을 영역만 표시한다. [#36](https://github.com/purpleCode53/PPB/pull/36)
- macOS에서 앱 종료 전에 데이터를 저장하고, 종료가 멈추면 남은 프로세스를 정리한다. [#38](https://github.com/purpleCode53/PPB/pull/38)

### [v0.2.3](https://github.com/purpleCode53/PPB/releases/tag/v0.2.3) (2026-12-11 KST)

- 북마크를 끌어 순서를 바꾸고, 우클릭 메뉴에서 폴더를 만들거나 북마크를 폴더로 옮길 수 있다. [#27](https://github.com/purpleCode53/PPB/pull/27)
- 방문 기록을 날짜별로 보거나 검색하고 삭제할 수 있다(Cmd+Y). [#26](https://github.com/purpleCode53/PPB/pull/26)
- 다운로드 기록에서 파일을 열거나 폴더에서 보고, 실패한 다운로드를 다시 시도할 수 있다(⇧⌘J). [#31](https://github.com/purpleCode53/PPB/pull/31)
- 번역 버튼으로 페이지를 번역하거나, 선택한 문장을 AI로 번역할 수 있다. [#30](https://github.com/purpleCode53/PPB/pull/30)
- 시크릿 창은 창별로 데이터를 격리한다(Cmd+Shift+N). [#29](https://github.com/purpleCode53/PPB/pull/29)
- AI 패널을 좌·우·위·아래로 끌어 배치할 수 있다. [#32](https://github.com/purpleCode53/PPB/pull/32)
- 라이트·다크 테마를 전환하고 사용자 색상을 설정할 수 있다. [#33](https://github.com/purpleCode53/PPB/pull/33)

### [v0.2.2](https://github.com/purpleCode53/PPB/releases/tag/v0.2.2) (2026-12-11 KST)

- 여러 탭을 한 질문에 보낼 수 있다.
- 페이지 캡처를 AI 질문에 첨부할 수 있다.
- 자주 쓰는 지시를 `/` 명령으로 저장할 수 있다.
- 북마크와 고정 탭을 사용할 수 있다.
- 비밀번호를 저장하고 채울 수 있다.
- AI가 위험한 동작을 하기 전에 확인 카드가 표시된다.
- GitHub Actions가 macOS·Windows·Linux 설치 파일을 빌드해 배포한다.

## AI 연결 설정

CLI 경로와 모델은 아래 설정 파일에서 바꿀 수 있다.

PPB는 PATH, 일반 설치 위치, 로그인 셸의 PATH에서 CLI를 찾는다. 자동으로 찾지 못하거나 기본 에이전트와 모델을 바꾸려면 앱 데이터 폴더에 `settings.json`을 만든다. macOS에서는 `~/Library/Application Support/ppb/settings.json`이다. 아래 경로와 모델은 예시이며 설치한 CLI에 맞게 바꾼다.

```json
{
  "ai": {
    "defaultAgent": "claude",
    "claude": { "path": "/path/to/claude", "model": "sonnet" },
    "codex": { "path": "/path/to/codex" }
  }
}
```

기존 설정의 `ai.claudePath`와 `ai.model`도 Claude 설정으로 읽는다.

개발 환경에서는 [`.env.example`](.env.example)을 `.env`로 복사해 `PPB_AI_AGENT`, `PPB_CLAUDE_PATH`, `PPB_CLAUDE_MODEL`, `PPB_CODEX_PATH`, `PPB_CODEX_MODEL`을 설정할 수 있다. 패키징된 앱에서는 CLI 자동 탐색 또는 `settings.json`을 사용한다. 사용자 설정과 에이전트 작업 폴더는 OS 앱 데이터 폴더에 저장된다.

## 개발 및 기여

CI와 같은 Node.js 24 환경에서 실행한다.

```bash
npm ci
npm run dev        # 개발 모드 (HMR)
npm run typecheck
npm run build      # 프로덕션 빌드 → out/
```

Electron 바이너리가 설치되지 않았다면 `node node_modules/electron/install.js`를 실행한다. 작업 및 PR 절차는 [CLAUDE.md의 worktree 안내](CLAUDE.md#세션별-worktree-작업-필수)를 참고한다.

### UI 언어 추가

`src/shared/i18n/locales/en.ts`를 `<언어 코드>.ts`(예: `ja.ts`)로 복사해 `code`, `name`, 메시지를 바꾸고 `npm run check:i18n`을 돌린다. 첫 실행 시 OS 언어 감지, **보기 > 언어** 메뉴, 설정값 검증은 이 목록을 그대로 따른다. 개발 중 시스템 언어는 `--lang=ko-KR`처럼 넘겨 바꿔 볼 수 있다.

### 패키징

로컬 패키징은 실제 `node_modules`에 `npm ci`로 설치한 환경에서 실행한다. 심볼릭 링크를 사용하면 Playwright 의존성이 패키지에서 빠질 수 있다.

```bash
npm run dist:mac     # macOS arm64 DMG
npm run dist:win     # Windows x64 NSIS 설치 파일
npm run dist:linux   # Linux AppImage
npm run dist:dir     # 설치 파일 대신 앱 폴더 생성
```

결과물은 `release/<버전>/`에 생긴다. [패키징 설정](electron-builder.yml)과 [릴리즈 절차](CLAUDE.md#버전과-릴리즈)를 참고한다.

### 자동화 테스트

- 외부 Playwright 도구 연결이 필요하면 `settings.json`에서 `automation.exposeEndpoint`를 `true`로 설정한다. 실행 후 앱 데이터 폴더의 `automation/endpoint.json`에 있는 `wsEndpoint`를 `chromium.connectOverCDP(wsEndpoint)`에 넘긴다. 실행할 때마다 주소가 바뀌며, 이 주소로 로그인된 탭까지 조작할 수 있으므로 필요한 동안만 켠다.
- 외부 CDP 연결에는 AI 패널의 조작 확인이 적용되지 않는다. 내장 AI의 확인 흐름은 [안전장치 코드](src/main/safety)와 [CDP 브리지](src/main/automation/cdpBridge.ts)에서 확인할 수 있다.
- 사이트 조작 확인 카드는 `node test/safety/server.mjs`로 띄운 로컬 페이지에서 시험할 수 있다. [테스트 페이지](test/safety/server.mjs)
