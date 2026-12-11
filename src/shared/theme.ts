import type { MessageKey } from './i18n'

export const THEME_IPC = {
  get: 'theme:get',
  select: 'theme:select',
  color: 'theme:color',
  reset: 'theme:reset',
  changed: 'theme:changed'
} as const

export type BaseTheme = 'light' | 'dark'

/** Customizable colors, by the message key that names them in the theme dialog. */
export const THEME_COLORS = {
  accent: 'themeColor.accent',
  toolbar: 'themeColor.toolbar',
  tabbar: 'themeColor.tabbar',
  'active-tab': 'themeColor.active-tab',
  sidebar: 'themeColor.sidebar'
} as const satisfies Record<string, MessageKey>

export type ThemeColor = keyof typeof THEME_COLORS
export type ThemeColors = Partial<Record<ThemeColor, string>>
export interface ThemeSettings {
  base: BaseTheme
  colors: Record<BaseTheme, ThemeColors>
}

export function isBaseTheme(value: unknown): value is BaseTheme {
  return value === 'light' || value === 'dark'
}

export function isThemeColor(value: unknown): value is ThemeColor {
  return typeof value === 'string' && Object.hasOwn(THEME_COLORS, value)
}

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
}

function colorOverrides(value: unknown): ThemeColors {
  const colors: ThemeColors = {}
  if (!value || typeof value !== 'object') return colors
  for (const [key, color] of Object.entries(value)) {
    if (isThemeColor(key) && isHexColor(color)) colors[key] = color.toLowerCase()
  }
  return colors
}

export function normalizeTheme(value: unknown): ThemeSettings {
  const stored = value as Partial<ThemeSettings> | null | undefined
  return {
    base: isBaseTheme(stored?.base) ? stored.base : 'light',
    colors: {
      light: colorOverrides(stored?.colors?.light),
      dark: colorOverrides(stored?.colors?.dark)
    }
  }
}
