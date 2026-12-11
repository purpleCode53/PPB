import type { BrowserApi } from '../shared/types'
import type { TranslateApi } from '../shared/translate'

declare global {
  interface Window {
    browser: BrowserApi
    translate: TranslateApi
  }
}
