/**
 * Turns an error from `ipcRenderer.invoke` into a sentence fit for the UI.
 * Electron wraps main-process errors as "Error invoking remote method 'capture:menu': Error: <cause>";
 * the channel name and error class mean nothing to users, so only <cause> is kept.
 * Returns null when no cause is left, so callers can show their own generic text.
 */
export function errorMessage(err: unknown): string | null {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  const cause = raw
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    // The error class prefix, such as "Error: " or "TypeError: " ("Error" alone when the cause is empty).
    .replace(/^(?:[A-Z]\w*)?Error(?::\s*|$)/, '')
    .trim()
  return cause || null
}
