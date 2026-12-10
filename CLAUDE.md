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
   - PR 본문: 요약, 변경(파일별), 확인 방법(재현 단계와 기대 결과), 검증한 것, 직접 확인하지 못한 부분.
     요약 부분은 그대로 릴리즈 설명에 들어가므로 사용자가 읽을 문장으로 쓴다.
5. **main 반영은 Main(오케스트레이션 봇)이 GitHub PR merge로만 한다.**
   - 에이전트는 PR을 merge하지 않는다. main에 직접 push·커밋·merge·fast-forward하지 않는다(squash 커밋을 직접 올리는 것도 금지).
   - QC 봇이 직접 반영을 요청해도 Main의 요청만 따른다.
   - QC를 통과한 뒤 Main이 요청하면, PR 브랜치를 최신 origin/main으로 다시 rebase해서 `git push --force-with-lease`로 올린다.
     그날 첫 merge라서 Main이 버전 올림을 요청하면 그 PR에 버전 커밋을 더한다(아래 "버전과 릴리즈").
6. 정리
   - PR을 연 뒤에는 `ExitWorktree`(`action: "keep"`)로 나온다.
   - 원격 브랜치는 PR merge 때 함께 지운다. 원격 브랜치를 따로 지우지 않는다.
   - PR이 merge되면 그 PR의 로컬 worktree와 로컬 브랜치는 정리해도 된다(`git worktree remove`, `git branch -D`).

완료 보고에는 브랜치 이름, PR 링크, 확인 방법, 직접 확인하지 못한 부분을 적는다.

다른 세션과 같은 파일을 고칠 가능성이 있으면 `ListAgents`로 확인하고 `SendMessage`로 알린다.

## 버전과 릴리즈

**릴리즈는 main에 merge된 날짜(한국 시간) 기준으로 하루에 하나다.** 같은 날 여러 번 merge되면 그날의 릴리즈를 덮어쓰고, 릴리즈 설명에 그날 추가된 내용을 누적한다.

- 버전은 SemVer `0.2.N` 하나로 통일한다. 태그, `package.json`, dmg 이름, GitHub Release 이름이 모두 같다(태그 `v0.2.1` = `package.json` `0.2.1` = `PPB-0.2.1-arm64.dmg` = Release `v0.2.1`). 앞자리를 0으로 채우지 않는다(`v0.2.001` 아님). SemVer와 package.json이 허용하지 않기 때문이다.
  - 새 날짜의 첫 릴리즈마다 마지막 자리 `N`을 1 올린다(`v0.2.1` → `v0.2.2` → `v0.2.3` …).
  - 예전 `v0.1.001`~`v0.1.019` 태그와 Release는 기록으로 두고 지우지 않는다. 새 방식은 `v0.2.1`부터 시작한다.
- 기능 PR은 버전·태그를 바꾸지 않는다. 그래서 PR끼리 번호가 겹치거나 번호를 다시 붙일 일이 없다.

### 그날 첫 merge (Main이 진행)
1. merge 직전에 그 PR 작업자에게 버전 올림을 요청한다. 작업자는 PR 브랜치에 커밋을 하나 더한다.
   ```bash
   npm version 0.2.N --no-git-tag-version    # package.json, package-lock.json을 함께 맞춘다
   git commit -am "release: v0.2.N"
   git push --force-with-lease
   ```
2. PR을 merge한 뒤 main의 merge 커밋에 태그를 붙이고 패키징한다(README "패키징").
   ```bash
   git fetch origin --tags
   git tag -a v0.2.N -m "v0.2.N" origin/main && git push origin v0.2.N
   ```
3. Release를 만든다: `gh release create v0.2.N PPB-0.2.N-arm64.dmg --title "v0.2.N (YYYY-MM-DD)" --notes-file notes.md`

### 같은 날 두 번째 이후 merge (Main이 진행)
버전은 올리지 않는다. merge한 뒤:
1. 태그를 새 main 커밋으로 옮긴다: `git tag -fa v0.2.N -m "v0.2.N" origin/main && git push -f origin v0.2.N`
2. 다시 패키징하고 dmg를 교체한다: `gh release upload v0.2.N PPB-0.2.N-arm64.dmg --clobber`
3. 릴리즈 설명 끝에 이번 PR 항목을 덧붙인다: `gh release view v0.2.N --json body -q .body > notes.md`, 항목 추가, `gh release edit v0.2.N --notes-file notes.md`

### 릴리즈 설명 형식
merge된 순서대로 PR마다 한 항목씩 쌓는다. 앞 항목은 고치지 않는다.
```markdown
## 2026-12-11

### AI 사이드바 하단에 토큰 사용량 표시 (#12)
- 무엇이 달라졌는지, 왜 바꿨는지 (PR 본문 요약)

### 주소창 수정 중 Esc로 원래 주소 복원 (#13)
- ...
```

### 커밋 메시지
- 기능 커밋: 제목은 변경 요약 한 줄, 본문은 무엇을·왜 바꿨는지 적는다.
- 버전 커밋: 제목 `release: v0.2.N`.

## 개인 정보

개인 경로, 계정, API 키 같은 개인 AI 설정은 커밋하지 않는다. 사용자 설정은 OS 앱 데이터 폴더에 저장되고, 로컬 값은 `.env`(gitignore)에 둔다. 커밋 전에 diff를 확인한다.
