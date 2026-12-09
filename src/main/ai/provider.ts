import type { AiAgentId, AiMode, PageContext } from '@shared/types'
import type { McpStdioServer } from '../automation/playwrightMcp'

export type { AiAgentId, AiMode } from '@shared/types'

export interface AskRequest {
  question: string
  /** Which CLI answers. Providers for a single agent ignore it. */
  agent?: AiAgentId
  /** `chat` answers from page text; `agent` may drive the browser's tabs (testing, automation). */
  mode: AiMode
  page: PageContext | null
  /** Called with each chunk of answer text as it streams in. */
  onDelta: (text: string) => void
}

/** A backend that answers questions about the current page. One instance holds one conversation. */
export interface AiProvider {
  ask(request: AskRequest): Promise<string>
  /** Forget the conversation; the next ask starts fresh. */
  reset(): void
  dispose(): void
}

/** Starts (if needed) the CDP bridge and returns the Playwright MCP server attached to PPB's tabs. */
export type BrowserMcpFactory = () => Promise<McpStdioServer>
