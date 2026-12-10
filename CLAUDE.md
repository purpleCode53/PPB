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

PR 담당이 main에 반영된 변경을 모아 배치 릴리즈 시점을 결정한다. 일반 PR merge는 배포를 시작하지 않는다.

1. PR 담당이 최신 main에서 버전만 올리는 릴리즈 PR을 준비한다. `npm version 0.2.N --no-git-tag-version`으로 `package.json`과 `package-lock.json`을 함께 변경한다. 이전에 사용한 태그는 재사용하지 않는다.
2. 같은 Main → QC → PR 절차로 릴리즈 PR을 검증·merge한다. PR 담당은 merge 결과의 정확한 main 커밋 SHA를 지정해 새 태그를 만들고 push한다.
   ```bash
   git fetch origin main --tags
   git tag -a v0.2.N -m "v0.2.N" <릴리즈-PR이-반영된-main-SHA>
   git push origin refs/tags/v0.2.N
   ```
3. GitHub Actions가 해당 태그의 커밋으로 세 플랫폼 설치 파일을 만든다. 모든 파일의 업로드와 검증이 끝나면 GitHub Release를 공개한다. 릴리즈 설명은 GitHub가 배치에 포함된 변경으로 생성한다.
4. PR 담당은 Actions 실행과 GH Release의 세 파일을 확인한다. 실패하면 같은 Actions 실행의 실패한 작업을 다시 실행한다. 버전이나 코드 수정이 필요하면 새 PR과 새 버전 태그를 사용한다. 기존 태그·Release·설치 파일은 보존한다.

### 커밋 메시지
- 기능 커밋: 제목은 변경 요약 한 줄, 본문은 무엇을·왜 바꿨는지 적는다.
- 버전 커밋: 제목 `release: v0.2.N`.

## 개인 정보

개인 경로, 계정, API 키 같은 개인 AI 설정은 커밋하지 않는다. 사용자 설정은 OS 앱 데이터 폴더에 저장되고, 로컬 값은 `.env`(gitignore)에 둔다. 커밋 전에 diff를 확인한다.
