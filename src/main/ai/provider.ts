import type { AiAgentId, AiEvent, AskResult, ConfirmAnswer, PageContext } from '@shared/types'
import type { McpStdioServer } from '../automation/playwrightMcp'
import type { AiImage } from './attachments'
import { t } from '../i18n'

export type { AiAgentId, AiEvent, AskResult } from '@shared/types'

export interface AskRequest {
  question: string
  /** Which CLI answers. Providers for a single agent ignore it. */
  agent?: AiAgentId
  /**
   * Tabs sent with the question: the active tab first (unless the user left it out), then the
   * tabs the user added. Empty when no page goes with it.
   */
  pages: PageContext[]
  /** The tab the user is looking at, so the prompt can mark it among several. */
  activeTabId?: number | null
  /** Captures the user attached, in order (already scaled/tiled for the model). */
  images?: AiImage[]
  /** Everything the agent does while answering: text, reasoning, tool calls. */
  onEvent: (event: AiEvent) => void
}

/**
 * A backend agent. One instance holds one conversation, in which the agent can both answer from
 * the page and operate the browser's tabs (Playwright MCP), as the request calls for.
 */
export interface AiProvider {
  ask(request: AskRequest): Promise<AskResult>
  /** Stops the answer in progress (the ask resolves with `stopped`); the conversation continues. */
  stop(agent?: AiAgentId): void
  /** Forget the conversation; the next ask starts fresh. */
  reset(): void
  dispose(): void
}

/** Starts (if needed) the CDP bridge and returns the Playwright MCP server attached to PPB's tabs. */
export type BrowserMcpFactory = () => Promise<McpStdioServer>

/** PPB's decision on one tool call (`mcp__browser__browser_click`, `browser_click`, ...) before it runs. */
export type ToolReviewer = (tool: string, input: unknown, options?: ToolReviewOptions) => Promise<ToolReview>

export interface ToolReviewOptions {
  /**
   * On a refusal, let the call through to the browser MCP server and have PPB's MCP filter answer
   * it with the refusal (and the user's reason) as the tool's result, so the model reads why.
   */
  refuseInTool?: boolean
}

/** `refusedInTool`: the MCP filter will answer the call with the refusal; let the call go ahead. */
export type ToolReview = ConfirmAnswer & { refusedInTool?: boolean }

/** The browser's tabs as the agents share them. */
export interface BrowserAccess {
  /** Playwright MCP for one agent; each agent connects to the CDP bridge under its own name. */
  mcp(agent: AiAgentId): Promise<McpStdioServer>
  /** An answering agent keeps the tabs; an idle agent's connection yields to the next agent. */
  setBusy(agent: AiAgentId, busy: boolean): void
  /** PPB's safety rules for a tool call; risky ones ask the user. */
  reviewTool(agent: AiAgentId, tool: string, input: unknown, options?: ToolReviewOptions): Promise<ToolReview>
}

/** The error for a question asked while the previous answer is still running. */
export const busyMessage = (): string => t('ai.busy')

/** Tool names as the UI shows them: `mcp__browser__browser_click` → `browser_click`. */
export function toolName(name: string): string {
  return name.replace(/^mcp__browser__/, '')
}

const MAX_TOOL_OUTPUT = 4000

/** The text parts of an MCP tool result (`[{type:'text', text}, …]` or a string), trimmed for display. */
export function toolOutput(content: unknown): string | undefined {
  let text: string
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    text = content
      .map((c) => {
        if (!c || typeof c !== 'object') return ''
        const part = c as { type?: string; text?: unknown }
        if (part.type === 'text') return String(part.text ?? '')
        return part.type === 'image' ? '[image]' : ''
      })
      .filter(Boolean)
      .join('\n')
  } else return undefined
  text = text.trim()
  if (!text) return undefined
  return text.length > MAX_TOOL_OUTPUT ? text.slice(0, MAX_TOOL_OUTPUT) + '\n…' : text
}
