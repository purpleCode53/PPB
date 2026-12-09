import type { PageContext } from '@shared/types'

export interface AskRequest {
  question: string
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
