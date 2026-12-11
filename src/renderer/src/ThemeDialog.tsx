import { useEffect, useRef, useState } from 'react'
import { THEME_COLORS, type ThemeColor, type ThemeSettings } from '@shared/theme'
import './theme-dialog.css'

const defaults: Record<ThemeSettings['base'], Record<ThemeColor, string>> = {
  light: { accent: '#5141c9', toolbar: '#ffffff', tabbar: '#eef0f3', 'active-tab': '#ffffff', sidebar: '#ffffff' },
  dark: { accent: '#b7aaff', toolbar: '#252833', tabbar: '#222530', 'active-tab': '#252833', sidebar: '#252833' }
}

const colorKeys = Object.keys(THEME_COLORS) as ThemeColor[]

export function useTheme(): ThemeSettings | null {
  const [theme, setTheme] = useState<ThemeSettings | null>(null)
  useEffect(() => {
    let current = true
    let received = false
    const apply = (next: ThemeSettings): void => {
      if (!current) return
      const root = document.documentElement
      root.dataset.theme = next.base
      for (const key of colorKeys) {
        const value = next.colors[next.base][key]
        if (value) root.style.setProperty(`--custom-${key}`, value)
        else root.style.removeProperty(`--custom-${key}`)
      }
      setTheme(next)
    }
    const stop = window.browser.theme.onChange((next) => {
      received = true
      apply(next)
    })
    void window.browser.theme.get().then((next) => {
      if (!received) apply(next)
    })
    return () => {
      current = false
      stop()
    }
  }, [])
  return theme
}

export function ThemeDialog({ theme, onClose }: { theme: ThemeSettings; onClose: () => void }): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [error, setError] = useState(false)
  const { base } = theme
  const colors = theme.colors[base]

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  function save(operation: Promise<void>): void {
    setError(false)
    void operation.catch(() => setError(true))
  }

  return (
    <dialog className="theme-dialog" ref={dialog} aria-labelledby="theme-title" onCancel={onClose}>
      <header>
        <h2 id="theme-title">테마</h2>
        <button type="button" onClick={onClose} aria-label="닫기">×</button>
      </header>
      <label className="theme-row">
        기본 테마
        <select value={base} onChange={(event) => save(window.browser.theme.select(event.currentTarget.value === 'dark' ? 'dark' : 'light'))}>
          <option value="light">라이트</option>
          <option value="dark">다크</option>
        </select>
      </label>
      <p className="theme-note">색상은 테마별로 저장됩니다. 글자가 잘 보이도록 화면에 적용되는 색조가 조정될 수 있습니다.</p>
      {colorKeys.map((key) => (
        <label className="theme-row" key={`${base}:${key}`}>
          {THEME_COLORS[key]}
          <input
            type="color"
            value={colors[key] ?? defaults[base][key]}
            onChange={(event) => save(window.browser.theme.setColor(base, key, event.currentTarget.value))}
          />
        </label>
      ))}
      {error && <p role="alert">테마를 저장하지 못했습니다.</p>}
      <footer>
        <button type="button" disabled={!Object.keys(colors).length} onClick={() => save(window.browser.theme.reset(base))}>
          초기화
        </button>
      </footer>
    </dialog>
  )
}
