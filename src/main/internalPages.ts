import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Local new-tab page bundled with the app, so opening a tab needs no network round trip. */
function newTabUrl(file: string): string {
  return process.env.ELECTRON_RENDERER_URL
    ? new URL(file, process.env.ELECTRON_RENDERER_URL).href
    : pathToFileURL(join(__dirname, '../renderer', file)).href
}

export const NEW_TAB_URL = newTabUrl('newtab.html')
export const INCOGNITO_TAB_URL = newTabUrl('incognito.html')

export function isNewTabUrl(url: string): boolean {
  return url === NEW_TAB_URL || url === INCOGNITO_TAB_URL
}
