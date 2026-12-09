# PPB — AI Browser

Electron + React + TypeScript 기반 AI 브라우저.

## 실행

```bash
npm install
npm run dev        # 개발 모드 (HMR)
npm run build      # 프로덕션 빌드 → out/
npm run typecheck
```

> Electron 바이너리가 설치되지 않았다면 `node node_modules/electron/install.js` 실행.

## 구조

```
src/
├── shared/types.ts          # IPC 채널 이름, 공유 타입 (TabInfo, BrowserApi 등)
├── main/                    # 메인 프로세스
│   ├── index.ts             # 창 생성, IPC 핸들러 등록
│   ├── tabs.ts              # TabManager: 탭마다 WebContentsView 하나
│   ├── url.ts               # 주소창 입력 → URL / 검색어 판별
│   └── ai.ts                # AI 레이어 (현재 스텁)
├── preload/index.ts         # contextBridge로 window.browser API 노출
└── renderer/                # 브라우저 UI (탭바, 주소창, AI 사이드패널)
```

### 동작 방식

- 브라우저 UI(React)는 메인 `BrowserWindow`에서 렌더링됨.
- 웹 페이지는 탭마다 별도의 `WebContentsView`(sandbox, Node 접근 없음)로 띄움.
- UI의 `.content` 영역 크기가 바뀌면 렌더러가 좌표를 메인 프로세스에 보내고, 활성 탭 뷰를 그 위치에 맞춤.
- AI 사이드패널 → `ai:ask` IPC → 메인 프로세스가 활성 페이지 텍스트를 추출해 AI 레이어에 전달.
  API 키는 메인 프로세스에서만 다룸.

## 로드맵

1. [ ] `src/main/ai.ts`에 Claude API 연결 (페이지 Q&A, 스트리밍)
2. [ ] 에이전트 모드: 클릭/입력/스크롤 도구로 페이지 조작
3. [ ] 키보드 단축키 (Cmd+T/W/L), 히스토리·북마크
