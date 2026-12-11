import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isBookmarkFolder, type Bookmark, type BookmarkFolder, type BookmarkNode, type TabInfo } from '@shared/types'
import { TabIcon } from './TabIcon'
import { useT } from '../i18n'

/** The saved bookmarks and folders (flat, see `BookmarkNode`), kept current across windows. */
export function useBookmarks(): BookmarkNode[] {
  const [bookmarks, setBookmarks] = useState<BookmarkNode[]>([])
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
  const t = useT()
  const bookmarks = useBookmarks()
  const saved = !!tab?.url && bookmarks.some((b) => !isBookmarkFolder(b) && b.url === tab.url)
  const disabled = !tab || tab.isNewTab || !tab.url
  return (
    <button
      className={saved ? 'bookmark-star on' : 'bookmark-star'}
      disabled={disabled}
      onClick={() => tab && void window.browser.bookmarks.toggle(tab.id)}
      aria-label={saved ? t('bookmarks.remove') : t('bookmarks.add')}
      aria-pressed={saved}
      title={saved ? t('bookmarks.removeTitle') : t('bookmarks.addTitle')}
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

/** Where a dragged bookmark or folder would land, and which marker shows it. */
interface DropTarget {
  folderId: string | null
  beforeId: string | null
  /** `before:<id>`, `after:<id>` (a line on that side of the entry) or `into:<folderId>` (folder highlighted). */
  marker: string
}

/** A drag carries this type, so links or text dragged in from elsewhere are ignored. */
const DRAG_TYPE = 'application/x-ppb-bookmark'
/** Holding a dragged bookmark over a folder this long opens it, to drop at a spot inside. */
const SPRING_OPEN_MS = 600

/**
 * Bookmarks bar under the toolbar, shown once there is a bookmark or folder. Click opens in the
 * current tab, middle-click or Cmd/Ctrl+click in a new tab; drag to reorder or to move in and out
 * of folders; right-click for open / rename / move / delete / new folder.
 *
 * A folder opens as an HTML dropdown, which has to sit where the page is: the page is a native view
 * drawn above all HTML, so `onCoverPage(true)` swaps it for a still image of itself while the
 * dropdown is open (see App).
 */
export function BookmarksBar({
  activeTabId,
  onCoverPage,
  dialogOpen = false
}: {
  activeTabId: number | null
  onCoverPage: (covered: boolean) => Promise<void>
  /** A dialog (방문 기록, 비밀번호 관리자) opened over the window: the folder menu closes under it. */
  dialogOpen?: boolean
}): React.JSX.Element | null {
  const t = useT()
  const nodes = useBookmarks()
  const [renaming, setRenaming] = useState<string | null>(null)
  /** A name box for a new folder, placed before this bar entry (null: at the end). */
  const [newFolder, setNewFolder] = useState<{ beforeId: string | null } | null>(null)
  const [openFolder, setOpenFolder] = useState<{ id: string; left: number; top: number } | null>(null)
  const [drop, setDrop] = useState<DropTarget | null>(null)
  const dragging = useRef<{ id: string; isFolder: boolean; fromMenu: boolean } | null>(null)
  const springTimer = useRef<number | null>(null)
  /** Bumped on every open/close, so a slow page snapshot can't reopen a menu closed meanwhile. */
  const openToken = useRef(0)
  /** A native context menu or dialog is up; the window losing focus to it must not close the folder. */
  const nativeMenuOpen = useRef(false)
  const menuRef = useRef<HTMLDivElement>(null)

  const top = nodes.filter((n) => isBookmarkFolder(n) || !n.folderId)
  const childrenOf = (folderId: string): Bookmark[] =>
    nodes.filter((n): n is Bookmark => !isBookmarkFolder(n) && n.folderId === folderId)

  const clearSpring = (): void => {
    if (springTimer.current !== null) window.clearTimeout(springTimer.current)
    springTimer.current = null
  }

  const closeFolder = useCallback((): void => {
    openToken.current++
    setOpenFolder(null)
    void onCoverPage(false)
  }, [onCoverPage])

  const showFolder = async (folderId: string, anchor: HTMLElement): Promise<void> => {
    const token = ++openToken.current
    const r = anchor.getBoundingClientRect()
    await onCoverPage(true)
    if (token !== openToken.current) return
    setOpenFolder({ id: folderId, left: Math.round(r.left), top: Math.round(r.bottom + 2) })
  }

  // Close the folder on Esc, a click elsewhere, a tab switch or the window losing focus.
  useEffect(() => {
    if (!openFolder) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || renaming) return
      e.stopPropagation()
      closeFolder()
    }
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Element | null
      if (menuRef.current?.contains(target) || target?.closest(`[data-folder-id="${openFolder.id}"]`)) return
      closeFolder()
    }
    const onBlur = (): void => {
      if (!nativeMenuOpen.current && !dragging.current) closeFolder()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [openFolder, renaming, closeFolder])

  useEffect(closeFolder, [activeTabId, closeFolder])
  useEffect(() => {
    if (dialogOpen) closeFolder()
  }, [dialogOpen, closeFolder])
  // The open folder was deleted (here or in another window).
  useEffect(() => {
    if (openFolder && !nodes.some((n) => n.id === openFolder.id)) closeFolder()
  }, [nodes, openFolder, closeFolder])
  // Give the page back if the bar goes away while a folder is open.
  useEffect(() => () => void onCoverPage(false), [onCoverPage])

  if (nodes.length === 0) return null

  const open = (bookmark: Bookmark, newTab: boolean): void => {
    if (newTab || activeTabId === null) void window.browser.tabs.create(bookmark.url)
    else void window.browser.tabs.navigate(activeTabId, bookmark.url)
  }

  const showMenu = (e: React.MouseEvent, id: string | null): void => {
    e.preventDefault()
    e.stopPropagation()
    nativeMenuOpen.current = true
    void window.browser.bookmarks.showMenu(id, e.clientX, e.clientY).then((action) => {
      // A folder deletion may still be asking in a dialog; that one ends with a bookmarks change.
      window.setTimeout(() => (nativeMenuOpen.current = false), 300)
      if (action === 'rename' && id) setRenaming(id)
      if (action === 'new-folder') {
        // Right after the entry clicked (for a bookmark in a folder: after that folder).
        const node = id ? nodes.find((n) => n.id === id) : undefined
        const anchor = node && !isBookmarkFolder(node) && node.folderId ? node.folderId : node?.id
        const at = anchor ? top.findIndex((n) => n.id === anchor) : -1
        closeFolder()
        setNewFolder({ beforeId: at >= 0 ? (top[at + 1]?.id ?? null) : null })
      }
    })
  }

  // Dragging -----------------------------------------------------------------------------------

  const startDrag = (e: React.DragEvent, node: BookmarkNode, fromMenu: boolean): void => {
    dragging.current = { id: node.id, isFolder: isBookmarkFolder(node), fromMenu }
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData(DRAG_TYPE, node.id)
    if (!isBookmarkFolder(node)) e.dataTransfer.setData('text/uri-list', node.url)
  }

  const endDrag = (): void => {
    dragging.current = null
    clearSpring()
    setDrop(null)
  }

  const accept = (e: React.DragEvent, target: DropTarget | null): void => {
    if (!dragging.current || !e.dataTransfer.types.includes(DRAG_TYPE)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = target ? 'move' : 'none'
    setDrop((prev) => (prev?.marker === target?.marker ? prev : target))
  }

  const onDrop = (e: React.DragEvent): void => {
    if (!dragging.current || !e.dataTransfer.types.includes(DRAG_TYPE)) return
    e.preventDefault()
    e.stopPropagation()
    const { id, fromMenu } = dragging.current
    if (drop) void window.browser.bookmarks.move(id, drop.folderId, drop.beforeId)
    endDrag()
    // Dragged out of the open folder: it has done its job.
    if (drop && fromMenu && drop.folderId !== openFolder?.id) closeFolder()
  }

  /** Over a bar entry: left or right half, or (dragging a bookmark over a folder) its middle. */
  const overBarEntry = (e: React.DragEvent, node: BookmarkNode, index: number): void => {
    const drag = dragging.current
    if (!drag) return
    const r = e.currentTarget.getBoundingClientRect()
    const f = (e.clientX - r.left) / r.width
    if (isBookmarkFolder(node) && !drag.isFolder && f > 0.25 && f < 0.75) {
      if (springTimer.current === null && openFolder?.id !== node.id && !drag.fromMenu) {
        const anchor = e.currentTarget as HTMLElement
        springTimer.current = window.setTimeout(() => {
          springTimer.current = null
          if (dragging.current) void showFolder(node.id, anchor)
        }, SPRING_OPEN_MS)
      }
      return accept(e, { folderId: node.id, beforeId: null, marker: `into:${node.id}` })
    }
    clearSpring()
    if (node.id === drag.id) return accept(e, null)
    if (f < 0.5) return accept(e, { folderId: null, beforeId: node.id, marker: `before:${node.id}` })
    accept(e, { folderId: null, beforeId: top[index + 1]?.id ?? null, marker: `after:${node.id}` })
  }

  /** Over a bookmark in the open folder: upper or lower half. */
  const overMenuEntry = (e: React.DragEvent, folderId: string, items: Bookmark[], index: number): void => {
    const drag = dragging.current
    if (!drag) return
    if (drag.isFolder) return accept(e, null)
    const item = items[index]
    if (item.id === drag.id) return accept(e, null)
    const r = e.currentTarget.getBoundingClientRect()
    if (e.clientY - r.top < r.height / 2) return accept(e, { folderId, beforeId: item.id, marker: `before:${item.id}` })
    accept(e, { folderId, beforeId: items[index + 1]?.id ?? null, marker: `after:${item.id}` })
  }

  const markerClass = (id: string): string =>
    drop?.marker === `before:${id}`
      ? ' drop-before'
      : drop?.marker === `after:${id}`
        ? ' drop-after'
        : drop?.marker === `into:${id}`
          ? ' drop-into'
          : ''

  // Rendering ----------------------------------------------------------------------------------

  const folderInput = (beforeId: string | null): React.JSX.Element | null =>
    newFolder && newFolder.beforeId === beforeId ? (
      <NameInput
        key="new-folder"
        initial={t('bookmarks.newFolderName')}
        label={t('bookmarks.newFolderLabel')}
        onDone={(name) => {
          setNewFolder(null)
          if (name !== null) void window.browser.bookmarks.createFolder(name, beforeId)
        }}
      />
    ) : null

  const lastTop = top[top.length - 1]
  const folder = openFolder ? nodes.find((n): n is BookmarkFolder => n.id === openFolder.id && isBookmarkFolder(n)) : undefined
  const folderItems = folder ? childrenOf(folder.id) : []

  return (
    <>
      <div
        className="bookmarks-bar"
        role="toolbar"
        aria-label={t('bookmarks.bar')}
        onContextMenu={(e) => showMenu(e, null)}
        // Past the last entry: drop at the end of the bar.
        onDragOver={(e) =>
          lastTop && accept(e, { folderId: null, beforeId: null, marker: `after:${lastTop.id}` })
        }
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            clearSpring()
            setDrop(null)
          }
        }}
        onDrop={onDrop}
      >
        {top.flatMap((node, index) => {
          const input = folderInput(node.id)
          if (node.id === renaming) {
            return [
              input,
              <NameInput
                key={node.id}
                initial={node.title}
                label={isBookmarkFolder(node) ? t('bookmarks.folderName') : t('bookmarks.bookmarkName')}
                onDone={(name) => {
                  setRenaming(null)
                  if (name !== null) void window.browser.bookmarks.rename(node.id, name)
                }}
              />
            ]
          }
          const common = {
            draggable: true,
            onDragStart: (e: React.DragEvent) => startDrag(e, node, false),
            onDragEnd: endDrag,
            onDragOver: (e: React.DragEvent) => overBarEntry(e, node, index),
            onDrop,
            onContextMenu: (e: React.MouseEvent) => showMenu(e, node.id)
          }
          const entry = isBookmarkFolder(node) ? (
            <button
              key={node.id}
              {...common}
              data-folder-id={node.id}
              className={`bookmark bookmark-folder${openFolder?.id === node.id ? ' open' : ''}${markerClass(node.id)}`}
              title={node.title}
              aria-haspopup="menu"
              aria-expanded={openFolder?.id === node.id}
              onClick={(e) => {
                if (openFolder?.id === node.id) closeFolder()
                else void showFolder(node.id, e.currentTarget)
              }}
            >
              <FolderIcon />
              <span className="bookmark-title">{node.title}</span>
            </button>
          ) : (
            <button
              key={node.id}
              {...common}
              className={`bookmark${markerClass(node.id)}`}
              title={`${node.title}\n${node.url}`}
              onClick={(e) => open(node, e.metaKey || e.ctrlKey)}
              // Keep the middle button from starting autoscroll.
              onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              onAuxClick={(e) => e.button === 1 && open(node, true)}
            >
              <TabIcon favicon={node.favicon} loading={false} />
              <span className="bookmark-title">{node.title}</span>
            </button>
          )
          return [input, entry]
        })}
        {folderInput(null)}
      </div>
      {folder && openFolder && (
        <FolderMenu
          ref={menuRef}
          folder={folder}
          items={folderItems}
          left={openFolder.left}
          top={openFolder.top}
          renaming={renaming}
          markerClass={markerClass}
          endMarker={drop?.marker === `end:${folder.id}`}
          onOpen={(bookmark, newTab) => {
            open(bookmark, newTab)
            closeFolder()
          }}
          onRenameDone={(id, name) => {
            setRenaming(null)
            if (name !== null) void window.browser.bookmarks.rename(id, name)
          }}
          onContextMenu={showMenu}
          onDragStart={(e, item) => startDrag(e, item, true)}
          onDragEnd={endDrag}
          onDragOverItem={(e, index) => overMenuEntry(e, folder.id, folderItems, index)}
          onDragOverEnd={(e) =>
            accept(e, dragging.current?.isFolder ? null : { folderId: folder.id, beforeId: null, marker: `end:${folder.id}` })
          }
          onDrop={onDrop}
        />
      )}
    </>
  )
}

/** The open folder's bookmarks, under its bar button. Drawn while the page view is swapped for a still image. */
function FolderMenu({
  ref,
  folder,
  items,
  left,
  top,
  renaming,
  markerClass,
  endMarker,
  onOpen,
  onRenameDone,
  onContextMenu,
  onDragStart,
  onDragEnd,
  onDragOverItem,
  onDragOverEnd,
  onDrop
}: {
  ref: React.Ref<HTMLDivElement>
  folder: BookmarkFolder
  items: Bookmark[]
  left: number
  top: number
  renaming: string | null
  markerClass: (id: string) => string
  endMarker: boolean
  onOpen: (bookmark: Bookmark, newTab: boolean) => void
  onRenameDone: (id: string, name: string | null) => void
  onContextMenu: (e: React.MouseEvent, id: string) => void
  onDragStart: (e: React.DragEvent, item: Bookmark) => void
  onDragEnd: () => void
  onDragOverItem: (e: React.DragEvent, index: number) => void
  onDragOverEnd: (e: React.DragEvent) => void
  onDrop: (e: React.DragEvent) => void
}): React.JSX.Element {
  const t = useT()
  const box = useRef<HTMLDivElement | null>(null)
  const [x, setX] = useState(left)
  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const width = box.current?.offsetWidth ?? 0
    setX(Math.max(8, Math.min(left, window.innerWidth - width - 8)))
  }, [left, items.length])
  return (
    <div
      ref={(el) => {
        box.current = el
        if (typeof ref === 'function') ref(el)
        else if (ref) (ref as React.RefObject<HTMLDivElement | null>).current = el
      }}
      className={`bookmark-menu${endMarker ? ' drop-end' : ''}`}
      role="menu"
      aria-label={folder.title}
      style={{ left: x, top, maxHeight: `calc(100vh - ${top + 8}px)` }}
      onContextMenu={(e) => e.preventDefault()}
      onDragOver={onDragOverEnd}
      onDrop={onDrop}
    >
      {items.length === 0 && <div className="bookmark-menu-empty">{t('bookmarks.empty')}</div>}
      {items.map((item, index) =>
        item.id === renaming ? (
          <NameInput
            key={item.id}
            initial={item.title}
            label={t('bookmarks.bookmarkName')}
            onDone={(name) => onRenameDone(item.id, name)}
          />
        ) : (
          <button
            key={item.id}
            role="menuitem"
            className={`bookmark-menu-item${markerClass(item.id)}`}
            title={`${item.title}\n${item.url}`}
            draggable
            onDragStart={(e) => onDragStart(e, item)}
            onDragEnd={onDragEnd}
            onDragOver={(e) => onDragOverItem(e, index)}
            onDrop={onDrop}
            onClick={(e) => onOpen(item, e.metaKey || e.ctrlKey)}
            onMouseDown={(e) => e.button === 1 && e.preventDefault()}
            onAuxClick={(e) => e.button === 1 && onOpen(item, true)}
            onContextMenu={(e) => onContextMenu(e, item.id)}
          >
            <TabIcon favicon={item.favicon} loading={false} />
            <span className="bookmark-title">{item.title}</span>
          </button>
        )
      )}
    </div>
  )
}

function FolderIcon(): React.JSX.Element {
  return (
    <svg className="bookmark-folder-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M1.75 4.25c0-.7.55-1.25 1.25-1.25h3.1l1.5 1.6H13c.7 0 1.25.55 1.25 1.25v6.15c0 .7-.55 1.25-1.25 1.25H3c-.7 0-1.25-.55-1.25-1.25z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Inline name editor: Enter or leaving the box saves (`onDone(name)`), Esc cancels (`onDone(null)`). */
function NameInput({
  initial,
  label,
  onDone
}: {
  initial: string
  label: string
  onDone: (name: string | null) => void
}): React.JSX.Element {
  const [value, setValue] = useState(initial)
  const done = useRef(false)
  const finish = (save: boolean): void => {
    if (done.current) return
    done.current = true
    onDone(save ? value : null)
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
          // Don't also close the find bar, the folder menu or another Esc listener.
          e.stopPropagation()
          finish(false)
        }
      }}
      aria-label={label}
      spellCheck={false}
    />
  )
}
