import type { PageContext } from '@shared/types'

export type AiMode = 'chat' | 'agent'

export interface AskRequest {
  question: string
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
