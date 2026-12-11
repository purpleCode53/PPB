import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { IPC, type SavedCommand } from '@shared/types'
import { handle } from './security'
import { t } from './i18n'

/**
 * Saved AI-panel commands ("/요약" → a prompt the user wrote). Kept in their own file in the OS
 * app-data folder, next to settings.json, so they survive restarts and updates.
 */
const FILE_VERSION = 1
export const MAX_COMMAND_NAME = 30
export const MAX_COMMAND_PROMPT = 4000
const MAX_COMMANDS = 200

/** Starter commands until the user saves their own list, in the UI language. */
const defaultCommands = (): SavedCommand[] => [
  { name: t('commands.defaultSummaryName'), prompt: t('commands.defaultSummaryPrompt') },
  { name: t('commands.defaultTranslateName'), prompt: t('commands.defaultTranslatePrompt') },
  { name: t('commands.defaultLinksName'), prompt: t('commands.defaultLinksPrompt') }
]

function commandsPath(): string {
  return join(app.getPath('userData'), 'commands.json')
}

/** Checks one list and returns it cleaned up; throws with a message the panel can show. */
export function validateCommands(input: unknown): SavedCommand[] {
  if (!Array.isArray(input)) throw new Error(t('commands.errorFormat'))
  if (input.length > MAX_COMMANDS) throw new Error(t('commands.errorTooMany', { max: MAX_COMMANDS }))
  const seen = new Set<string>()
  return input.map((item) => {
    const raw = item as Partial<SavedCommand> | null
    const name = String(raw?.name ?? '').trim().replace(/^\/+/, '')
    const prompt = String(raw?.prompt ?? '').trim()
    if (!name) throw new Error(t('commands.errorNameRequired'))
    if (/\s/.test(name)) throw new Error(t('commands.errorNameSpace', { name }))
    if (name.length > MAX_COMMAND_NAME) throw new Error(t('commands.errorNameTooLong', { max: MAX_COMMAND_NAME, name }))
    if (!prompt) throw new Error(t('commands.errorPromptRequired', { name }))
    if (prompt.length > MAX_COMMAND_PROMPT) throw new Error(t('commands.errorPromptTooLong', { name, max: MAX_COMMAND_PROMPT }))
    const key = name.toLowerCase()
    if (seen.has(key)) throw new Error(t('commands.errorDuplicate', { name }))
    seen.add(key)
    return { name, prompt }
  })
}

export function loadCommands(): SavedCommand[] {
  const path = commandsPath()
  if (!existsSync(path)) return defaultCommands()
  try {
    const file = JSON.parse(readFileSync(path, 'utf8')) as { commands?: unknown }
    return validateCommands(file.commands ?? [])
  } catch (err) {
    // Keep the broken file for the user to look at; start from the defaults meanwhile.
    console.warn(`[commands] ignoring unreadable ${path}:`, err)
    return defaultCommands()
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
