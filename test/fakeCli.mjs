// Keeps e2e runs off the real AI CLIs. PPB looks for `claude` and `codex` on PATH (and in the
// login shell's PATH) when PPB_CLAUDE_PATH / PPB_CODEX_PATH aren't set, and reads each CLI's model
// list when a window opens, so a test that doesn't point both variables at fakes would run the
// real CLI with the real account. A test without a fake of its own gets one that answers nothing.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let dir
function unavailable(name) {
  dir ??= mkdtempSync(join(tmpdir(), 'ppb-no-cli-'))
  const path = join(dir, name)
  // Exits at once: PPB shows the agent's model list as unavailable (기본값 only).
  writeFileSync(path, `#!/bin/sh\necho "${name}: not available in PPB tests" >&2\nexit 1\n`, { mode: 0o755 })
  return path
}

/** PPB_CLAUDE_PATH and PPB_CODEX_PATH for a test launch: the given fakes, the rest unavailable stubs. */
export function fakeCliEnv({ claude, codex } = {}) {
  return { PPB_CLAUDE_PATH: claude ?? unavailable('claude'), PPB_CODEX_PATH: codex ?? unavailable('codex') }
}
