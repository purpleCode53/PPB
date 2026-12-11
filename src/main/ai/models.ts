import { execFile } from 'node:child_process'
import { BrowserWindow } from 'electron'
import {
  AI_MODEL_IPC,
  AI_MODEL_PRESETS,
  isValidModel,
  type AiModelPreset,
  type AiModelsState
} from '@shared/aiModels'
import type { AiAgentId } from '@shared/types'
import { t } from '../i18n'
import { handle } from '../security'
import { envModel, envModelIgnored, loadSettings, saveAgentModel } from '../settings'
import { cliEnv, findCli } from './findCli'

/**
 * Which model each agent runs. The choice is saved in settings.json (`ai.<agent>.model`) and read
 * by the providers before every message, so it applies from the next message. Shared by all
 * windows, incognito ones included: it is a preference, not browsing data.
 */

const AGENT_IDS: AiAgentId[] = ['claude', 'codex']

/** Codex's own list (`codex debug models`), once per run; the presets until it answers. */
let codexModels: AiModelPreset[] | null = null
let codexLoading: Promise<void> | null = null

/** Agents answering right now; their model is locked until the answer ends. */
const answering = new Set<AiAgentId>()

/** Called by the agent hub when an agent starts or finishes an answer. */
export function setAnswering(agent: AiAgentId, busy: boolean): void {
  if (answering.has(agent) === busy) return
  if (busy) answering.add(agent)
  else answering.delete(agent)
  broadcast()
}

export function modelsState(): AiModelsState {
  const { ai } = loadSettings()
  const entry = (id: AiAgentId): AiModelsState[AiAgentId] => ({
    model: ai[id].model ?? null,
    presets: selectableModels(id),
    lockedByEnv: !!envModel(id),
    envIgnored: envModelIgnored(id),
    answering: answering.has(id)
  })
  return { claude: entry('claude'), codex: entry('codex') }
}

function selectableModels(agent: AiAgentId): AiModelPreset[] {
  return (agent === 'codex' && codexModels) || AI_MODEL_PRESETS[agent]
}

function broadcast(): void {
  const state = modelsState()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) win.webContents.send(AI_MODEL_IPC.changed, state)
  }
}

/** The models Codex lists for pickers (visibility `list`), in its order. */
export function parseCodexCatalog(json: string): AiModelPreset[] {
  const catalog = JSON.parse(json) as { models?: { slug?: unknown; display_name?: unknown; visibility?: unknown }[] }
  const models = Array.isArray(catalog?.models) ? catalog.models : []
  return models
    .filter((m) => m.visibility === 'list' && isValidModel(m.slug))
    .slice(0, 12)
    .map((m) => ({ id: m.slug as string, label: typeof m.display_name === 'string' && m.display_name ? m.display_name : (m.slug as string) }))
}

function loadCodexModels(): void {
  if (codexModels || codexLoading) return
  const bin = findCli('codex', loadSettings().ai.codex.path)
  if (!bin) return
  codexLoading = new Promise<void>((resolve) => {
    execFile(bin, ['debug', 'models'], { env: cliEnv(bin), timeout: 15_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      try {
        if (err) throw err
        const list = parseCodexCatalog(stdout)
        if (list.length) {
          codexModels = list
          broadcast()
        }
      } catch (error) {
        // Older CLIs have no catalog command; the presets stay.
        console.warn('[ai] codex model list unavailable:', error instanceof Error ? error.message : error)
      }
      resolve()
    })
  }).finally(() => {
    codexLoading = null
  })
}

export function registerModelIpc(): void {
  handle(AI_MODEL_IPC.get, () => {
    loadCodexModels()
    return modelsState()
  })
  handle(AI_MODEL_IPC.set, (_event, agent: unknown, model: unknown) => {
    if (!AGENT_IDS.includes(agent as AiAgentId)) throw new Error(t('model.unknownAgent'))
    const id = agent as AiAgentId
    if (model !== null && !isValidModel(model)) throw new Error(t('model.invalid'))
    if (answering.has(id)) throw new Error(t('model.busy'))
    if (model !== null && !selectableModels(id).some((preset) => preset.id === model)) {
      throw new Error(t('model.notSelectable'))
    }
    saveAgentModel(id, model ?? undefined)
    broadcast()
    return modelsState()
  })
}
