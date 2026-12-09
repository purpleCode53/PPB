import type { PageContext } from '@shared/types'

/**
 * Placeholder for the AI layer. Next step: send the question plus page context to the Claude API
 * (API key from the main process environment; never expose it to renderers).
 */
export async function askAboutPage(question: string, page: PageContext | null): Promise<string> {
  const where = page ? `"${page.title}" (${page.url}), ${page.text.length.toLocaleString()} chars of text` : 'no open page'
  return `[AI not connected yet]\nQuestion: ${question}\nContext: ${where}`
}
