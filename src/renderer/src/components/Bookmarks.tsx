import { useEffect, useRef, useState } from 'react'
import type { Bookmark, TabInfo } from '@shared/types'
import { TabIcon } from './TabIcon'

/** The saved bookmarks, kept current across windows. */
export function useBookmarks(): Bookmark[] {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([])
  useEffect(() => {
    let live = true
    void window.browser.bookmarks.list().then((list) => live && setBookmarks(list))
    const off = window.browser.bookmarks.onChange(setBookmarks)
    return () => {
      live = false
      off()
    }
  }, [])
  return bookmarks
}

/** Star next to the address bar: filled when the page is bookmarked. Click (or Cmd+D) toggles it. */
export function BookmarkStar({ tab }: { tab: TabInfo | null }): React.JSX.Element {
  const bookmarks = useBookmarks()
  const saved = !!tab?.url && bookmarks.some((b) => b.url === tab.url)
  const disabled = !tab || tab.isNewTab || !tab.url
  return (
    <button
      className={saved ? 'bookmark-star on' : 'bookmark-star'}
      disabled={disabled}
      onClick={() => tab && void window.browser.bookmarks.toggle(tab.id)}
      aria-label={saved ? '북마크 제거' : '북마크 추가'}
      aria-pressed={saved}
      title={saved ? '북마크 제거 (⌘D)' : '북마크 추가 (⌘D)'}
    >
      <svg className="toolbar-icon" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M8 1.9l1.85 3.85 4.2.55-3.07 2.92.78 4.18L8 11.38l-3.76 2.02.78-4.18L1.95 6.3l4.2-.55z"
          fill={saved ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  )
}

/**
 * Bookmarks bar under the toolbar, shown once there is a bookmark. Click opens in the current tab,
 * middle-click or Cmd/Ctrl+click in a new tab; right-click for open / rename / delete.
 */
export function BookmarksBar({ activeTabId }: { activeTabId: number | null }): React.JSX.Element | null {
  const bookmarks = useBookmarks()
  const [renaming, setRenaming] = useState<string | null>(null)
  if (bookmarks.length === 0) return null

  const open = (bookmark: Bookmark, newTab: boolean): void => {
    if (newTab || activeTabId === null) void window.browser.tabs.create(bookmark.url)
    else void window.browser.tabs.navigate(activeTabId, bookmark.url)
  }

  return (
    <div className="bookmarks-bar" role="toolbar" aria-label="북마크">
      {bookmarks.map((bookmark) =>
        bookmark.id === renaming ? (
          <RenameInput key={bookmark.id} bookmark={bookmark} onDone={() => setRenaming(null)} />
        ) : (
          <button
            key={bookmark.id}
            className="bookmark"
            title={`${bookmark.title}\n${bookmark.url}`}
            onClick={(e) => open(bookmark, e.metaKey || e.ctrlKey)}
            // Keep the middle button from starting autoscroll.
            onMouseDown={(e) => e.button === 1 && e.preventDefault()}
            onAuxClick={(e) => e.button === 1 && open(bookmark, true)}
            onContextMenu={(e) => {
              e.preventDefault()
              void window.browser.bookmarks.showMenu(bookmark.id, e.clientX, e.clientY).then((action) => {
                if (action === 'rename') setRenaming(bookmark.id)
              })
            }}
          >
            <TabIcon favicon={bookmark.favicon} loading={false} />
            <span className="bookmark-title">{bookmark.title}</span>
          </button>
        )
      )}
    </div>
  )
}

/** Inline title editor: Enter or leaving the box saves, Esc cancels. */
function RenameInput({ bookmark, onDone }: { bookmark: Bookmark; onDone: () => void }): React.JSX.Element {
  const [value, setValue] = useState(bookmark.title)
  const done = useRef(false)
  const finish = (save: boolean): void => {
    if (done.current) return
    done.current = true
    if (save) void window.browser.bookmarks.rename(bookmark.id, value)
    onDone()
  }
  return (
    <input
      className="bookmark-rename"
      value={value}
      autoFocus
      onFocus={(e) => e.target.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(true)
        else if (e.key === 'Escape') {
          // Don't also close the find bar or another Esc listener.
          e.stopPropagation()
          finish(false)
        }
      }}
      aria-label="북마크 이름"
      spellCheck={false}
    />
  )
}
