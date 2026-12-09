import { execFileSync } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

let loginShellPath: string[] | null = null

/**
 * PATH as the user's login shell sees it. Apps launched from Finder/Dock get a minimal PATH,
 * so CLIs installed through npm/nvm/Homebrew wouldn't be found otherwise. Read once, best effort.
 */
function loginShellDirs(): string[] {
  if (loginShellPath) return loginShellPath
  loginShellPath = []
  if (process.platform === 'win32') return loginShellPath
  try {
    const shell = process.env.SHELL || '/bin/zsh'
    const out = execFileSync(shell, ['-ilc', 'printf "__PPB_PATH__%s" "$PATH"'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const path = out.split('__PPB_PATH__').pop() ?? ''
    loginShellPath = path.trim().split(delimiter).filter(Boolean)
  } catch {
    // Slow or broken shell profile: fall back to the fixed locations.
  }
  return loginShellPath
}

/**
 * Locates a CLI executable: an explicitly configured path, then PATH, common install
 * locations, and finally the login shell's PATH.
 */
export function findCli(binary: string, configured?: string): string | null {
  const exe = process.platform === 'win32' ? `${binary}.exe` : binary
  const inDirs = (dirs: string[]): string[] => dirs.map((dir) => join(dir, exe))
  const fixed = [
    join(homedir(), '.local', 'bin'),
    join(homedir(), `.${binary}`, 'local'),
    join(homedir(), '.npm-global', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ]
  return (
    firstExecutable([configured, ...inDirs((process.env.PATH ?? '').split(delimiter).filter(Boolean)), ...inDirs(fixed)]) ??
    firstExecutable(inDirs(loginShellDirs()))
  )
}

function firstExecutable(paths: (string | undefined)[]): string | null {
  for (const path of paths) {
    if (!path) continue
    try {
      accessSync(path, constants.X_OK)
      return path
    } catch {
      // try next
    }
  }
  return null
}

/**
 * Environment for running a CLI found by findCli. npm-installed CLIs (e.g. `codex`) are scripts
 * run through `#!/usr/bin/env node`, so node and the CLI's own folder must be on PATH even when
 * PPB was launched from Finder.
 */
export function cliEnv(bin: string): NodeJS.ProcessEnv {
  const dirs = [dirname(bin), ...(process.env.PATH ?? '').split(delimiter), ...loginShellDirs()].filter(Boolean)
  return { ...process.env, PATH: [...new Set(dirs)].join(delimiter) }
}
