# PPB

Electron + React + TypeScript AI 브라우저. 실행·구조·설정은 README.md 참고.

## 세션별 worktree 작업 (필수)

이 저장소는 여러 Claude 세션이 동시에 작업한다. 서로의 변경을 덮어쓰지 않도록 **각 세션은 자기 git worktree에서만 파일을 수정한다.**

1. **파일을 수정하기 전에** 현재 위치가 `.claude/worktrees/<이름>/` 안이 아니면 `EnterWorktree` 도구를 호출한다.
   `name`은 작업 내용을 나타내는 짧은 이름(예: `newtab-prewarm`, `capture-shortcut`). 브랜치는 `worktree-<이름>`으로 생긴다.
   - 읽기·질문 답변만 하는 세션은 worktree가 필요 없다.
   - 메인 작업 폴더의 추적 파일 수정은 hook(`.claude/hooks/require-worktree.sh`)이 막는다. Bash로 우회해서 수정하지 않는다.
2. worktree 안에서 준비:
   - `node_modules`는 메인 폴더의 것이 자동으로 symlink된다. 의존성을 바꾸는 작업이면 symlink를 지우고 그 worktree에서 `npm install`.
   - AI 기능을 개발 모드로 실행하려면 메인 폴더의 `.env`를 연결한다: `ln -s ../../../.env .env` (gitignore됨).
3. 작업과 커밋은 worktree 브랜치에서 한다. `npm run typecheck`와 `npm run build`가 통과해야 한다.
4. 작업이 끝나면 **PR로만** main에 반영한다. main에 직접 커밋·merge·fast-forward하지 않는다.
   ```bash
   git fetch origin
   git rebase origin/main                    # worktree 안에서, 최신 main 위로. 충돌은 자기 브랜치에서 해결
   git push -u origin worktree-<이름>
   gh pr create --base main --head worktree-<이름> --title "v0.1.NNN: <요약>" --body "..."
   ```
   - PR은 커밋 하나로 만든다(필요하면 squash). 이 커밋에서 버전을 올리고 태그를 붙인다. 형식은 아래 "버전과 커밋 메시지" 참고.
   - 다른 PR과 버전 번호가 겹치면, 나중에 merge되는 쪽이 rebase하면서 다음 번호로 올리고 태그도 다시 붙인다.
   - PR 본문: 요약, 변경(파일별), 확인 방법(재현 단계와 기대 결과), 검증한 것, 직접 확인하지 못한 부분.
   - **PR merge는 QC 확인과 사용자 승인 뒤에 한다. 직접 merge하지 않는다.**
5. PR을 연 뒤에는 `ExitWorktree`(`action: "keep"`)로 나온다. PR이 merge되면 worktree와 브랜치를 정리한다(`git worktree remove`, `git branch -d`).

완료 보고에는 브랜치 이름, PR 링크, 버전과 태그, 확인 방법, 직접 확인하지 못한 부분을 적는다.

다른 세션과 같은 파일을 고칠 가능성이 있으면 `ListAgents`로 확인하고 `SendMessage`로 알린다.

## 버전과 커밋 메시지

- 버전은 `v0.1.NNN`(세 자리, 0 채움)이고 PR마다 1씩 올린다. 다음 번호는 `git fetch --tags` 후 `git tag -l 'v*'`(다른 세션이 로컬에 먼저 붙인 태그 포함)와 열린 PR 제목(`gh pr list`) 중 가장 큰 번호 + 1.
- `package.json`(과 `npm install --package-lock-only`로 `package-lock.json`)의 `version`은 semver라 `0.1.N`으로 쓴다(예: v0.1.004 → `0.1.4`).
- 커밋 제목은 버전만(`v0.1.004`), 본문은 `[기능 이름]` 섹션별로 무엇을·왜 바꿨는지 적는다.
- 태그는 같은 이름의 annotated 태그: `git tag -a v0.1.004 -m "v0.1.004"` 후 `git push origin v0.1.004`. rebase로 커밋이 바뀌면 태그를 지우고 다시 붙인다(`git tag -f`, `git push -f origin v0.1.004`).

## 개인 정보

개인 경로, 계정, API 키 같은 개인 AI 설정은 커밋하지 않는다. 사용자 설정은 OS 앱 데이터 폴더에 저장되고, 로컬 값은 `.env`(gitignore)에 둔다. 커밋 전에 diff를 확인한다.
