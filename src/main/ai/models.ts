import { BrowserWindow } from 'electron'
import { AI_MODEL_IPC, isValidModel, type AiAgentModel, type AiModelPreset, type AiModelsState } from '@shared/aiModels'
import type { AiAgentId } from '@shared/types'
import { t } from '../i18n'
import { handle } from '../security'
import { envModel, envModelIgnored, loadSettings, saveAgentModel } from '../settings'
import { findCli } from './findCli'
import { readCatalog } from './modelCatalog'

/**
 * Which model each agent runs. The choice is saved in settings.json (`ai.<agent>.model`) and read
 * by the providers before every message, so it applies from the next message. Shared by all
 * windows, incognito ones included: it is a preference, not browsing data.
 *
 * The pickers list only what the agent's CLI reports for the signed-in account (modelCatalog).
 * The list is read when a window first asks for it, again when it is older than STALE_MS, and
 * whenever the user asks (다시 시도 / 새로 고침). Until a read succeeds, and when the CLI is
 * missing, signed out or fails, the picker offers 기본값 alone. A listed model the account then
 * refuses is dropped until the user reads the list again.
 */

const AGENT_IDS: AiAgentId[] = ['claude', 'codex']

/** A list older than this is read again the next time a window asks for it. */
const STALE_MS = 10 * 60_000

interface Catalog {
  status: AiAgentModel['list']['status']
  models: AiModelPreset[]
  defaultModel?: AiModelPreset
  error?: string
  updatedAt?: number
  /** When the last read ended, successful or not. */
  checkedAt?: number
  loading?: Promise<void>
  /** Asked to read again while a read was running. */
  again?: boolean
}

const catalogs: Record<AiAgentId, Catalog> = {
  claude: { status: 'loading', models: [] },
  codex: { status: 'loading', models: [] }
}

/** Models the account refused when used, per agent; left out until the user reads the list again. */
const refused: Record<AiAgentId, Set<string>> = { claude: new Set(), codex: new Set() }

/** Agents answering right now; their model is locked until the answer ends. */
const answering = new Set<AiAgentId>()

/** Called by the agent hub when an agent starts or finishes an answer. */
export function setAnswering(agent: AiAgentId, busy: boolean): void {
  if (answering.has(agent) === busy) return
  if (busy) answering.add(agent)
  else answering.delete(agent)
  broadcast()
}

/**
 * Called when the CLI refused a model on use (model not found / not available to the account):
 * it leaves the list, so it can't be picked again. A saved choice stays and shows as off-list.
 */
export function markModelRefused(agent: AiAgentId, model: string): void {
  if (!model || refused[agent].has(model)) return
  refused[agent].add(model)
  if (catalogs[agent].models.some((m) => m.id === model)) broadcast()
}

function selectableModels(agent: AiAgentId): AiModelPreset[] {
  const catalog = catalogs[agent]
  return catalog.status === 'ready' ? catalog.models.filter((m) => !refused[agent].has(m.id)) : []
}

export function modelsState(): AiModelsState {
  const { ai } = loadSettings()
  const entry = (id: AiAgentId): AiAgentModel => {
    const catalog = catalogs[id]
    return {
      model: ai[id].model ?? null,
      presets: selectableModels(id),
      list: {
        status: catalog.status,
        ...(catalog.error ? { error: catalog.error } : {}),
        ...(catalog.updatedAt ? { updatedAt: catalog.updatedAt } : {})
      },
      ...(catalog.status === 'ready' && catalog.defaultModel ? { defaultModel: catalog.defaultModel } : {}),
      lockedByEnv: !!envModel(id),
      envIgnored: envModelIgnored(id),
      answering: answering.has(id)
    }
  }
  return { claude: entry('claude'), codex: entry('codex') }
}

function broadcast(): void {
  const state = modelsState()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) win.webContents.send(AI_MODEL_IPC.changed, state)
  }
}

/** Reads the agent's list when it was never read or is stale (always with `force`); resolves when done. */
function loadCatalog(agent: AiAgentId, force = false): Promise<void> {
  const catalog = catalogs[agent]
  if (catalog.loading) {
    if (force) catalog.again = true
    return catalog.loading
  }
  if (!force && catalog.checkedAt !== undefined && Date.now() - catalog.checkedAt < STALE_MS) return Promise.resolve()
  const bin = findCli(agent, loadSettings().ai[agent].path)
  if (!bin) {
    const changed = catalog.status !== 'missing'
    Object.assign(catalog, { status: 'missing', models: [], defaultModel: undefined, error: undefined, checkedAt: Date.now() })
    if (changed) broadcast()
    return Promise.resolve()
  }
  // A first read (or one after a failure) shows as loading; a re-read keeps the list it has.
  if (catalog.status !== 'ready' && catalog.status !== 'loading') {
    Object.assign(catalog, { status: 'loading', error: undefined })
    broadcast()
  }
  catalog.loading = readCatalog(agent, bin)
    .then(
      (result) => {
        Object.assign(catalog, {
          status: result.status,
          models: result.models,
          defaultModel: result.defaultModel,
          error: undefined,
          updatedAt: Date.now()
        })
      },
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        console.warn(`[ai] ${agent} model list unavailable:`, message)
        // Nothing says which models this account can use now: 기본값 only.
        Object.assign(catalog, { status: 'failed', models: [], defaultModel: undefined, error: message.slice(0, 300) })
      }
    )
    .finally(() => {
      catalog.checkedAt = Date.now()
      catalog.loading = undefined
      broadcast()
      if (catalog.again) {
        catalog.again = false
        void loadCatalog(agent, true)
      }
    })
  return catalog.loading
}

export function registerModelIpc(): void {
  handle(AI_MODEL_IPC.get, () => {
    for (const id of AGENT_IDS) void loadCatalog(id)
    return modelsState()
  })
  handle(AI_MODEL_IPC.refresh, async (_event, agent: unknown) => {
    if (agent !== undefined && agent !== null && !AGENT_IDS.includes(agent as AiAgentId)) throw new Error(t('model.unknownAgent'))
    const ids = agent ? [agent as AiAgentId] : AGENT_IDS
    for (const id of ids) refused[id].clear()
    await Promise.all(ids.map((id) => loadCatalog(id, true)))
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
