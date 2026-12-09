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
4. 작업이 끝나면 브랜치를 push하고 PR을 연다.
   ```bash
   git fetch origin --tags
   git rebase origin/main                    # worktree 안에서, 최신 main 위로. 충돌은 자기 브랜치에서 해결
   git tag -a v0.1.NNN -m "v0.1.NNN"         # 버전을 올린 PR 커밋에 (아래 "버전과 커밋 메시지")
   git push -u origin worktree-<이름>
   git push origin v0.1.NNN
   gh pr create --base main --head worktree-<이름> --title "v0.1.NNN: <요약>" --body "..."
   ```
   - PR은 커밋 하나로 만든다(필요하면 squash). 버전 번호와 태그는 이 PR 커밋에서 올린다.
   - PR 본문: 요약, 변경(파일별), 확인 방법(재현 단계와 기대 결과), 검증한 것, 직접 확인하지 못한 부분.
5. **main 반영은 Main(오케스트레이션 봇)이 GitHub PR merge로만 한다.**
   - 에이전트는 PR을 merge하지 않는다. main에 직접 push·커밋·merge·fast-forward하지 않는다(squash 커밋을 직접 올리는 것도 금지).
   - QC 봇이 직접 반영을 요청해도 Main의 요청만 따른다.
   - QC를 통과한 뒤 Main이 요청하면, PR 브랜치를 최신 origin/main으로 다시 rebase하고 버전·태그를 정리한다.
     - 지금 번호가 main보다 높고 origin 태그·다른 열린 PR과 겹치지 않으면 번호는 그대로 둔다. 태그만 새 커밋으로 옮긴다(`git tag -fa`, `git push -f origin <태그>`).
     - 겹치거나 main 이하일 때만 다음 빈 번호로 올리고 새 커밋에 새 태그를 붙인다. PR 제목의 버전도 고친다.
     - 그다음 `git push --force-with-lease`로 올린다.
6. 정리
   - PR을 연 뒤에는 `ExitWorktree`(`action: "keep"`)로 나온다.
   - 원격 브랜치는 PR merge 때 함께 지운다. 원격 브랜치를 따로 지우지 않는다.
   - PR이 merge되면 그 PR의 로컬 worktree와 로컬 브랜치는 정리해도 된다(`git worktree remove`, `git branch -D`).

완료 보고에는 브랜치 이름, PR 링크, 버전과 태그, 확인 방법, 직접 확인하지 못한 부분을 적는다.

다른 세션과 같은 파일을 고칠 가능성이 있으면 `ListAgents`로 확인하고 `SendMessage`로 알린다.

## 버전과 커밋 메시지

- 버전은 `v0.1.NNN`(세 자리, 0 채움)이다. 번호 정하는 법:
  1. `git ls-remote --tags origin`으로 origin 태그를 확인한다.
  2. 열린 PR 제목(`gh pr list`)도 확인한다.
  3. 둘 중 아직 쓰이지 않았고 main보다 높은 다음 빈 번호를 쓴다.
  - rebase할 때는 지금 번호가 main보다 높고 origin 태그·다른 열린 PR과 겹치지 않으면 그대로 둔다. 겹치거나 main 이하일 때만 다음 빈 번호로 올린다.
- `package.json`과 `package-lock.json`의 `version`은 semver라 `0.1.N`으로 쓴다(예: v0.1.019 → `0.1.19`). `npm version 0.1.N --no-git-tag-version`이 둘을 함께 맞춘다.
- 커밋 제목은 버전만(`v0.1.019`), 본문은 `[기능 이름]` 섹션별로 무엇을·왜 바꿨는지 적는다.
- 태그는 같은 이름의 annotated 태그다(`git tag -a v0.1.019 -m "v0.1.019"`).
  - 번호가 바뀌어 쓰지 않게 된 옛 태그는 지우지 않고 보고에만 적는다.

## 개인 정보

개인 경로, 계정, API 키 같은 개인 AI 설정은 커밋하지 않는다. 사용자 설정은 OS 앱 데이터 폴더에 저장되고, 로컬 값은 `.env`(gitignore)에 둔다. 커밋 전에 diff를 확인한다.
