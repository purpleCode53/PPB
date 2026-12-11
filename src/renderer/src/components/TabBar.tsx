import type { TabsState } from '@shared/types'
import { TabIcon } from './TabIcon'
import { useT } from '../i18n'

export function TabBar({ state }: { state: TabsState }): React.JSX.Element {
  const t = useT()
  const api = window.browser.tabs
  return (
    <div className="tabbar">
      {state.tabs.map((tab) => (
        <div
          key={tab.id}
          className={['tab', tab.id === state.activeId ? 'active' : '', tab.pinned ? 'pinned' : ''].join(' ')}
          onClick={() => void api.activate(tab.id)}
          // Pinned tabs don't close by middle-click (or ×); unpin them from the menu first.
          onAuxClick={(e) => e.button === 1 && !tab.pinned && void api.close(tab.id)}
          onContextMenu={(e) => {
            e.preventDefault()
            void api.showMenu(tab.id, e.clientX, e.clientY)
          }}
          title={tab.title}
        >
          <TabIcon favicon={tab.favicon} loading={tab.isLoading} />
          {!tab.pinned && <span className="tab-title">{tab.isNewTab ? t('common.newTab') : tab.title}</span>}
          {!tab.pinned && (
            <button
              className="tab-close"
              onClick={(e) => {
                e.stopPropagation()
                void api.close(tab.id)
              }}
              aria-label={t('tabs.close')}
            >
              ×
            </button>
          )}
        </div>
      ))}
      <button className="tab-new" onClick={() => void api.create()} aria-label={t('tabs.new')}>
        +
      </button>
    </div>
  )
}
