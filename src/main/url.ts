const SEARCH_URL = 'https://www.google.com/search?q='

/** Turns address-bar input into a URL: explicit URLs pass through, hostnames get https://, anything else becomes a search. */
export function resolveInput(input: string): string {
  const text = input.trim()
  if (!text) return 'about:blank'
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/\s/.test(text)) {
    // Has a scheme (https:, about:, file:, ...). "localhost:3000" also lands here, so fix that up.
    if (/^localhost(:\d+)?/i.test(text)) return `http://${text}`
    return text
  }
  const looksLikeHost =
    !/\s/.test(text) && (/^localhost(:\d+)?(\/|$)/i.test(text) || /^[^/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text))
  if (looksLikeHost) {
    return /^localhost/i.test(text) ? `http://${text}` : `https://${text}`
  }
  return SEARCH_URL + encodeURIComponent(text)
}
