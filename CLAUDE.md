# PPB

Electron + React + TypeScript AI 브라우저. 실행·구조·설정은 README.md 참고.

## 세션별 worktree 작업 (필수)

이 저장소는 여러 Claude 세션이 동시에 작업한다. 서로의 변경을 덮어쓰지 않도록 **각 세션은 자기 git worktree에서만 파일을 수정한다.**

1. **파일을 수정하기 전에** 현재 위치가 `.claude/worktrees/<이름>/` 안이 아니면 `EnterWorktree` 도구를 호출한다.
   `name`은 작업 내용을 나타내는 짧은 이름(예: `newtab-prewarm`, `capture-shortcut`). 브랜치는 `worktree-<이름>`으로 생긴다.
   - **worktree에 들어가면 먼저 최신 origin/main 기준으로 맞춘다.** worktree는 메인 폴더의 현재 HEAD(`worktree.baseRef: head`)에서 만들어지므로 옛 main에서 시작할 수 있다.
     ```bash
     git fetch origin --tags
     git reset --hard origin/main   # 새로 만든 브랜치(아직 커밋 없음)일 때
     git rebase origin/main         # 이미 커밋이 있는 브랜치일 때
     ```
   - 읽기·질문 답변만 하는 세션은 worktree가 필요 없다.
   - 메인 작업 폴더의 추적 파일 수정은 hook(`.claude/hooks/require-worktree.sh`)이 막는다. Bash로 우회해서 수정하지 않는다.
2. worktree 안에서 준비:
   - `node_modules`는 메인 폴더의 것이 자동으로 symlink된다. 의존성을 바꾸는 작업이면 symlink를 지우고 그 worktree에서 `npm install`.
   - AI 기능을 개발 모드로 실행하려면 메인 폴더의 `.env`를 연결한다: `ln -s ../../../.env .env` (gitignore됨).
3. 작업과 커밋은 worktree 브랜치에서 한다. `npm run typecheck`와 `npm run build`가 통과해야 한다.
4. 작업이 끝나면 브랜치를 push하고 PR을 연다. **기능 PR은 버전과 태그를 건드리지 않는다**(아래 "버전과 릴리즈").
   ```bash
   git fetch origin --tags
   git rebase origin/main                    # worktree 안에서, 최신 main 위로. 충돌은 자기 브랜치에서 해결
   git push -u origin worktree-<이름>
   gh pr create --base main --head worktree-<이름> --title "<요약>" --body "..."
   ```
   - PR은 커밋 하나로 만든다(필요하면 squash).
   - PR 제목은 그대로 릴리즈 설명의 항목이 된다(GitHub 자동 생성 노트). 사용자가 읽을 한 문장으로 쓴다.
   - PR 본문: 요약, 변경(파일별), 확인 방법(재현 단계와 기대 결과), 검증한 것, 직접 확인하지 못한 부분.
     본문은 릴리즈 설명에 들어가지 않는다. 리뷰와 QC를 위한 것이다.
5. **PR 담당이 GitHub PR merge로 main에 반영한다.**
   - Main은 작업을 조율하고 PR 링크, 정확한 head SHA, 테스트케이스와 기대 결과를 QC에 넘긴다.
   - QC는 해당 SHA를 검증한다. FAIL이면 재현 결과를 Main에 돌려보내고, PASS이면 PR 링크와 검증한 SHA를 PR 담당에게 넘긴다.
   - PR 담당은 현재 head가 검증된 SHA인지 확인한 뒤 merge한다(`gh pr merge --match-head-commit <검증한-SHA>`). rebase, 수정 등으로 SHA가 바뀌면 Main을 통해 새 SHA를 QC에 다시 넘긴다.
   - 작업 에이전트와 Main, QC는 merge를 PR 담당에게 맡긴다. main 반영은 GitHub PR로만 진행한다.
6. 정리
   - PR을 연 뒤에는 `ExitWorktree`(`action: "keep"`)로 나온다.
   - PR 담당이 merge할 때 원격 브랜치를 함께 정리한다.
   - PR이 merge되면 그 PR의 로컬 worktree와 로컬 브랜치는 정리해도 된다(`git worktree remove`, `git branch -D`).

완료 보고에는 브랜치 이름, PR 링크와 head SHA, 확인 방법, 직접 확인하지 못한 부분을 적는다.

다른 세션과 같은 파일을 고칠 가능성이 있으면 `ListAgents`로 확인하고 `SendMessage`로 알린다.

## 버전과 릴리즈

PR 담당이 main에 반영된 변경을 모아 배치 릴리즈 시점을 정한다. 일반 PR merge는 배포를 시작하지 않는다. 설치 파일은 GitHub Actions(`.github/workflows/release.yml`)가 만들고 올린다. 사람이 로컬에서 패키징해 Release에 올리지 않는다.

- 버전은 SemVer `0.2.N` 하나다. 태그 `v0.2.N`, `package.json`·`package-lock.json`의 `0.2.N`, 설치 파일 이름(`PPB-0.2.N-…`)이 모두 같은 번호다. 앞자리를 0으로 채우지 않는다(`v0.2.001` 아님).
  - 릴리즈마다 직전 릴리즈 태그의 `N`에 1을 더한다(`git tag -l 'v0.2.*' --sort=-v:refname | head -1`). 날짜와 상관없이 릴리즈 단위로 오른다.
  - 예전 `v0.1.001`~`v0.1.019` 태그와 Release는 기록으로 두고 지우지 않는다.
- **GitHub Release 이름은 `v0.2.N (YYYY-MM-DD)`이다.** 날짜는 태그를 만든 시각의 한국 시간 날짜이고, 워크플로가 자동으로 붙인다. 태그·`package.json`·설치 파일 이름에는 날짜를 넣지 않는다.
- 기능 PR은 버전·태그를 바꾸지 않는다. 버전 커밋은 릴리즈 PR에만 들어간다.
- 한 번 push한 태그는 옮기거나 지우거나 다시 쓰지 않는다. 워크플로도 강제 이동·삭제된 태그는 무시한다.

### 릴리즈 절차 (PR 담당)
1. 최신 main에서 버전만 올리는 릴리즈 PR을 만든다. 기능 변경은 넣지 않는다.
   ```bash
   git fetch origin --tags
   git switch -c release-v0.2.N origin/main
   npm version 0.2.N --no-git-tag-version    # package.json, package-lock.json을 함께 맞춘다
   git commit -am "release: v0.2.N"
   git push -u origin release-v0.2.N
   gh pr create --base main --head release-v0.2.N --title "release: v0.2.N" --body "배치 릴리즈 버전"
   ```
2. 다른 PR과 같은 Main → QC → PR 담당 절차로 검증한 뒤 merge한다. PR 체크(세 플랫폼 패키징)가 통과해야 한다.
3. 릴리즈 PR이 반영된 main 커밋에 **주석 태그**(`-a`)를 만들어 push한다. 태그 시각이 Release 이름의 날짜가 된다.
   ```bash
   git fetch origin main --tags
   git tag -a v0.2.N -m "v0.2.N" <릴리즈-PR이-반영된-main-SHA>
   git push origin refs/tags/v0.2.N
   ```
   워크플로는 태그가 main의 first-parent 이력에 있는지, 태그 버전과 `package.json` 버전이 같은지 확인한다. 하나라도 다르면 validate에서 멈추고 아무것도 공개하지 않는다.
4. Actions가 태그 커밋으로 macOS arm64 DMG, Windows x64 설치 파일, Linux x64 AppImage를 만든다. 세 파일의 업로드와 체크섬 확인이 끝나야 Release를 공개한다.
5. PR 담당이 결과를 확인한다.
   ```bash
   gh run list --workflow release.yml --event push --limit 3     # 태그 실행 찾기
   gh run watch <run-id>
   gh release view v0.2.N --json name,isDraft,assets --jq '{name, isDraft, assets: [.assets[].name]}'
   ```
   - 기대 결과: 이름 `v0.2.N (YYYY-MM-DD)`, `isDraft: false`, 설치 파일 세 개
   - 실패하면 같은 실행의 실패한 작업만 다시 돌린다(`gh run rerun <run-id> --failed`). 같은 실행이면 만들어 둔 draft를 이어서 쓴다.
   - 버전이나 코드를 고쳐야 하면 새 PR과 새 버전 태그를 쓴다. 기존 태그·Release·설치 파일은 그대로 둔다.

### 릴리즈 설명
- GitHub가 자동으로 만든다(`--generate-notes`). 직전 Release 이후 main에 merge된 PR의 **제목**과 번호, 작성자가 목록으로 들어간다. 릴리즈 PR(`release: v0.2.N`)도 한 줄로 들어간다.
- PR 본문은 들어가지 않는다. 그래서 PR 제목을 사용자가 읽을 문장으로 쓴다(위 4단계).
- 설명을 손으로 고쳐야 하면 공개된 뒤 `gh release edit v0.2.N --notes-file notes.md`로 고친다. 태그와 설치 파일은 건드리지 않는다.

### 설치된 앱을 새 릴리즈로 바꿀 때 (macOS)
Release의 DMG를 받아 `/Applications/PPB.app`을 바꾼다. 새 앱을 임시 이름으로 먼저 복사해서, 복사가 실패해도 기존 앱이 남게 한다.
```bash
V=0.2.N
DL=$(mktemp -d)
gh release download "v$V" --pattern "PPB-$V-arm64.dmg" --dir "$DL"
osascript -e 'quit app "PPB"' 2>/dev/null; sleep 2; pkill -x PPB 2>/dev/null || true   # 실행 중이면 종료
MNT=$(hdiutil attach -nobrowse -readonly "$DL/PPB-$V-arm64.dmg" | awk -F'\t' '/\/Volumes\//{print $NF}')
rm -rf /Applications/PPB.app.new
ditto "$MNT/PPB.app" /Applications/PPB.app.new \
  && rm -rf /Applications/PPB.app && mv /Applications/PPB.app.new /Applications/PPB.app
hdiutil detach "$MNT"; rm -rf "$DL"
open /Applications/PPB.app
defaults read /Applications/PPB.app/Contents/Info.plist CFBundleShortVersionString     # 0.2.N이 나와야 한다
```
- `.app`을 저장소의 `release/` 폴더에 두지 않는다. Spotlight·Launchpad에 PPB가 여러 개 보인다.
- 서명이 없어서 처음 열 때 macOS 경고가 뜨면 우클릭 → 열기.

### 커밋 메시지
- 기능 커밋: 제목은 변경 요약 한 줄, 본문은 무엇을·왜 바꿨는지 적는다.
- 버전 커밋(릴리즈 PR에만): 제목 `release: v0.2.N`.

## 개인 정보

개인 경로, 계정, API 키 같은 개인 AI 설정은 커밋하지 않는다. 사용자 설정은 OS 앱 데이터 폴더에 저장되고, 로컬 값은 `.env`(gitignore)에 둔다. 커밋 전에 diff를 확인한다.
