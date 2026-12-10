import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { IPC, type SavedCommand } from '@shared/types'
import { handle } from './security'

/**
 * Saved AI-panel commands ("/요약" → a prompt the user wrote). Kept in their own file in the OS
 * app-data folder, next to settings.json, so they survive restarts and updates.
 */
const FILE_VERSION = 1
export const MAX_COMMAND_NAME = 30
export const MAX_COMMAND_PROMPT = 4000
const MAX_COMMANDS = 200

const DEFAULT_COMMANDS: SavedCommand[] = [
  { name: '요약', prompt: '이 페이지를 세 줄로 요약해 줘' },
  { name: '번역', prompt: '이 페이지의 핵심 내용을 한국어로 번역해 줘' },
  { name: '링크점검', prompt: '이 페이지의 링크를 하나씩 열어 보고 깨진 링크가 있는지 알려 줘' }
]

function commandsPath(): string {
  return join(app.getPath('userData'), 'commands.json')
}

/** Checks one list and returns it cleaned up; throws with a message the panel can show. */
export function validateCommands(input: unknown): SavedCommand[] {
  if (!Array.isArray(input)) throw new Error('명령 목록 형식이 잘못되었습니다.')
  if (input.length > MAX_COMMANDS) throw new Error(`명령은 ${MAX_COMMANDS}개까지 저장할 수 있습니다.`)
  const seen = new Set<string>()
  return input.map((item) => {
    const raw = item as Partial<SavedCommand> | null
    const name = String(raw?.name ?? '').trim().replace(/^\/+/, '')
    const prompt = String(raw?.prompt ?? '').trim()
    if (!name) throw new Error('명령 이름을 입력하세요.')
    if (/\s/.test(name)) throw new Error(`명령 이름에는 공백을 쓸 수 없습니다: ${name}`)
    if (name.length > MAX_COMMAND_NAME) throw new Error(`명령 이름은 ${MAX_COMMAND_NAME}자까지입니다: ${name}`)
    if (!prompt) throw new Error(`/${name} 의 지시문을 입력하세요.`)
    if (prompt.length > MAX_COMMAND_PROMPT) throw new Error(`/${name} 의 지시문은 ${MAX_COMMAND_PROMPT}자까지입니다.`)
    const key = name.toLowerCase()
    if (seen.has(key)) throw new Error(`이미 있는 명령 이름입니다: /${name}`)
    seen.add(key)
    return { name, prompt }
  })
}

export function loadCommands(): SavedCommand[] {
  const path = commandsPath()
  if (!existsSync(path)) return DEFAULT_COMMANDS.map((c) => ({ ...c }))
  try {
    const file = JSON.parse(readFileSync(path, 'utf8')) as { commands?: unknown }
    return validateCommands(file.commands ?? [])
  } catch (err) {
    // Keep the broken file for the user to look at; start from the defaults meanwhile.
    console.warn(`[commands] ignoring unreadable ${path}:`, err)
    return DEFAULT_COMMANDS.map((c) => ({ ...c }))
  }
}

export function saveCommands(input: unknown): SavedCommand[] {
  const commands = validateCommands(input)
  const path = commandsPath()
  mkdirSync(dirname(path), { recursive: true })
  // Write then rename, so a crash mid-write never leaves a half-written file.
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify({ version: FILE_VERSION, commands }, null, 2) + '\n')
  renameSync(tmp, path)
  return commands
}

export function registerCommandsIpc(): void {
  // Only the UI page may read or replace the saved commands (security.ts checks the sender).
  handle(IPC.commandsList, () => loadCommands())
  handle(IPC.commandsSave, (_e, commands: unknown) => saveCommands(commands))
}
