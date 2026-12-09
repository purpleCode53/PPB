#!/bin/bash
# PreToolUse hook (Edit|Write|NotebookEdit): sessions must edit in their own git worktree,
# not in the main checkout, so parallel Claude sessions don't overwrite each other.
#
# Blocks a file edit only when the file belongs to the main checkout of this repository
# and is not gitignored. Allowed: files inside a worktree (.claude/worktrees/<name>/...),
# gitignored files (.env, build output), and anything outside the repository.

input=$(cat)
file=$(printf '%s' "$input" | jq -r '.tool_input.file_path // .tool_input.notebook_path // empty')
[ -z "$file" ] && exit 0

# Nearest existing directory (the file, or even its folder, may not exist yet).
dir=$(dirname "$file")
while [ ! -d "$dir" ] && [ "$dir" != "/" ]; do dir=$(dirname "$dir"); done

toplevel=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null) || exit 0
common=$(git -C "$dir" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || exit 0
main=$(dirname "$common")

# Only this project's repository (the one holding this script), not e.g. a dotfiles repo in $HOME.
project_common=$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || exit 0
[ "$common" != "$project_common" ] && exit 0

# In a linked worktree, the toplevel differs from the main checkout.
[ "$toplevel" != "$main" ] && exit 0

# Gitignored files are local-only and can't collide in commits.
git -C "$toplevel" check-ignore -q -- "$file" 2>/dev/null && exit 0

reason="이 프로젝트는 세션마다 git worktree에서 작업합니다 (CLAUDE.md 참고). 메인 작업 폴더의 파일($file)은 직접 수정할 수 없습니다. 먼저 EnterWorktree 도구로 이 작업용 worktree를 만든 뒤(name: 작업 이름), 그 안의 같은 파일을 수정하세요."
jq -n --arg r "$reason" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $r}}'
exit 0
