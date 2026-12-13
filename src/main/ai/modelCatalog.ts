import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { app } from 'electron'
import { isValidModel, type AiModelPreset } from '@shared/aiModels'
import type { AiAgentId } from '@shared/types'
import { spawnCli } from '../cliProcesses'
import { cliEnv } from './findCli'

/**
 * Reads which models the agent's CLI offers the signed-in account, from the CLI itself:
 *  - Claude Code: the stream-json control protocol's `initialize` answer lists `models` (aliases
 *    with the model each one runs on, `resolvedModel`) and the `account` it runs on.
 *  - Codex: app-server's `model/list` (the account's picker list) and `account/read`.
 * Nothing is sent to a model: the process is started, asked, and stopped.
 */

export interface CatalogResult {
  status: 'ready' | 'signedOut'
  models: AiModelPreset[]
  defaultModel?: AiModelPreset
}

/** How long a CLI may take to answer before the list counts as failed. */
const PROBE_TIMEOUT_MS = 20_000
/** At most this many models from one CLI (a picker, not a catalog browser). */
const MAX_MODELS = 30

export function readCatalog(agent: AiAgentId, bin: string): Promise<CatalogResult> {
  return agent === 'claude' ? readClaude(bin) : readCodex(bin)
}

// ---- parsing (exported for tests) ----

interface ClaudeModelInfo {
  value?: unknown
  resolvedModel?: unknown
  displayName?: unknown
  description?: unknown
}

/** The name the CLI gives a Claude model: `Opus 5.5` when its description starts with the name and a version. */
function claudeLabel(m: ClaudeModelInfo, value: string): string {
  const name = typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : value
  const head = typeof m.description === 'string' ? m.description.split(' · ')[0].trim() : ''
  // "Opus 5.5 · Best for everyday, complex tasks": the CLI's own name with the version.
  if (head.length <= 40 && head.toLowerCase().startsWith(`${name.toLowerCase()} `) && /^\s*\d/.test(head.slice(name.length))) {
    return head
  }
  return name
}

/** The `initialize` answer → the models (besides `default`) and the model `default` runs on. */
export function parseClaudeInit(response: any): CatalogResult {
  if (!Array.isArray(response?.models)) throw new Error('the CLI did not list its models')
  if (response.account?.tokenSource === 'none' && (response.account.apiProvider ?? 'firstParty') === 'firstParty') {
    return { status: 'signedOut', models: [] }
  }
  let defaultResolved: string | undefined
  const models: AiModelPreset[] = []
  for (const m of response.models as ClaudeModelInfo[]) {
    const resolved = isValidModel(m?.resolvedModel) ? m.resolvedModel : undefined
    if (m?.value === 'default') {
      defaultResolved = resolved
      continue
    }
    if (!isValidModel(m?.value) || models.some((p) => p.id === m.value)) continue
    models.push({ id: m.value, label: claudeLabel(m, m.value), ...(resolved && resolved !== m.value ? { resolved } : {}) })
  }
  const list = distinct(models.slice(0, MAX_MODELS))
  const defaultModel = defaultResolved
    ? (list.find((p) => p.resolved === defaultResolved || p.id === defaultResolved) ?? { id: defaultResolved, label: defaultResolved })
    : undefined
  return { status: 'ready', models: list, ...(defaultModel ? { defaultModel } : {}) }
}

/** `model/list` pages → the picker's models (hidden ones left out), in the CLI's order. */
export function parseCodexModels(data: any[]): CatalogResult {
  const models: AiModelPreset[] = []
  let defaultModel: AiModelPreset | undefined
  for (const m of data) {
    const id = isValidModel(m?.model) ? m.model : isValidModel(m?.id) ? m.id : null
    if (!id || m.hidden === true || models.some((p) => p.id === id)) continue
    const preset = { id, label: typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : id }
    models.push(preset)
    if (m.isDefault === true) defaultModel = preset
  }
  const list = distinct(models.slice(0, MAX_MODELS))
  if (defaultModel) defaultModel = list.find((p) => p.id === defaultModel!.id)
  return { status: 'ready', models: list, ...(defaultModel ? { defaultModel } : {}) }
}

/** Two models with one name (two versions the CLI names alike) get their IDs added, so both can be told apart. */
function distinct(models: AiModelPreset[]): AiModelPreset[] {
  const count = new Map<string, number>()
  for (const m of models) count.set(m.label.toLowerCase(), (count.get(m.label.toLowerCase()) ?? 0) + 1)
  return models.map((m) => ((count.get(m.label.toLowerCase()) ?? 0) > 1 ? { ...m, label: `${m.label} (${m.id})` } : m))
}

// ---- probes ----

const workDir = (agent: AiAgentId): string => {
  const dir = join(app.getPath('userData'), 'ai-workspace', agent)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Runs the CLI, hands its stdout lines to `onLine` until `finish` is called, then stops it. */
function probe<T>(
  bin: string,
  args: string[],
  agent: AiAgentId,
  talk: (send: (msg: object) => void, onLine: (handler: (msg: any) => void) => void, finish: (result: T | Error) => void) => void
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false
    let stderr = ''
    const proc = spawnCli(bin, args, { cwd: workDir(agent), env: cliEnv(bin) })
    const finish = (result: T | Error): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      proc.stdin.end()
      proc.kill()
      if (result instanceof Error) reject(result)
      else resolve(result)
    }
    const timer = setTimeout(() => finish(new Error('the CLI did not answer in time')), PROBE_TIMEOUT_MS)
    let handler: (msg: any) => void = () => {}
    createInterface({ input: proc.stdout }).on('line', (line) => {
      let msg: unknown
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      handler(msg)
    })
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-500)
    })
    proc.stdin.on('error', () => {})
    proc.on('error', (err) => finish(err))
    proc.on('exit', (code, signal) => {
      const detail = stderr.trim().split('\n').filter(Boolean).pop()
      finish(new Error(`the CLI exited (${code ?? signal})${detail ? `: ${detail}` : ''}`))
    })
    talk(
      (msg) => {
        if (!done) proc.stdin.write(JSON.stringify(msg) + '\n')
      },
      (h) => {
        handler = h
      },
      finish
    )
  })
}

function readClaude(bin: string): Promise<CatalogResult> {
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--tools', '',
    '--strict-mcp-config',
    '--setting-sources', '',
    '--no-session-persistence'
  ]
  return probe<CatalogResult>(bin, args, 'claude', (send, onLine, finish) => {
    onLine((msg) => {
      if (msg?.type !== 'control_response' || msg.response?.request_id !== 'ppb-models') return
      if (msg.response.subtype !== 'success') return finish(new Error(String(msg.response.error ?? 'initialize failed')))
      try {
        finish(parseClaudeInit(msg.response.response))
      } catch (error) {
        finish(error as Error)
      }
    })
    send({ type: 'control_request', request_id: 'ppb-models', request: { subtype: 'initialize' } })
  })
}

function readCodex(bin: string): Promise<CatalogResult> {
  return probe<CatalogResult>(bin, ['app-server'], 'codex', (send, onLine, finish) => {
    let nextId = 1
    const waiting = new Map<number, (msg: any) => void>()
    const request = (method: string, params: unknown): Promise<any> =>
      new Promise((resolve) => {
        const id = nextId++
        waiting.set(id, resolve)
        send({ id, method, params })
      })
    onLine((msg) => {
      if (typeof msg?.id !== 'number' || msg.method !== undefined) return
      const answer = waiting.get(msg.id)
      waiting.delete(msg.id)
      answer?.(msg)
    })
    const run = async (): Promise<CatalogResult> => {
      const init = await request('initialize', { clientInfo: { name: 'ppb', title: 'PPB', version: app.getVersion() } })
      if (init.error) throw new Error(init.error.message ?? 'initialize failed')
      send({ method: 'initialized' })
      // A CLI without account/read still lists its models; only a clear "no account" counts.
      const account = await request('account/read', {})
      if (!account.error && account.result && !account.result.account && account.result.requiresOpenaiAuth === true) {
        return { status: 'signedOut', models: [] }
      }
      const data: any[] = []
      let cursor: string | undefined
      for (let page = 0; page < 5; page++) {
        const list = await request('model/list', { limit: 100, ...(cursor ? { cursor } : {}) })
        if (list.error) throw new Error(list.error.message ?? 'model/list failed')
        if (!Array.isArray(list.result?.data)) throw new Error('the CLI did not list its models')
        data.push(...list.result.data)
        cursor = typeof list.result.nextCursor === 'string' && list.result.nextCursor ? list.result.nextCursor : undefined
        if (!cursor) break
      }
      return parseCodexModels(data)
    }
    run().then(finish, (error: Error) => finish(error))
  })
}
