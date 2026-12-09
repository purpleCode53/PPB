import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

const EXE = process.platform === 'win32' ? 'claude.exe' : 'claude'

/**
 * Locates the Claude Code CLI. Apps launched from Finder/Explorer don't inherit the shell PATH,
 * so common install locations are checked as well.
 */
export function findClaude(configured?: string): string | null {
  const candidates = [
    configured,
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, EXE)),
    join(homedir(), '.local', 'bin', EXE),
    join(homedir(), '.claude', 'local', EXE),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude'
  ]
  for (const path of candidates) {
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
