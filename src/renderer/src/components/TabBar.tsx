import type { TabsState } from '@shared/types'

export function TabBar({ state }: { state: TabsState }): React.JSX.Element {
  const api = window.browser.tabs
  return (
    <div className="tabbar">
      {state.tabs.map((tab) => (
        <div
          key={tab.id}
          className={`tab ${tab.id === state.activeId ? 'active' : ''}`}
          onClick={() => void api.activate(tab.id)}
          onAuxClick={(e) => e.button === 1 && void api.close(tab.id)}
          title={tab.title}
        >
          {tab.isLoading ? (
            <span className="tab-icon spinner" />
          ) : tab.favicon ? (
            <img className="tab-icon" src={tab.favicon} alt="" />
          ) : (
            <span className="tab-icon" />
          )}
          <span className="tab-title">{tab.title}</span>
          <button
            className="tab-close"
            onClick={(e) => {
              e.stopPropagation()
              void api.close(tab.id)
            }}
            aria-label="탭 닫기"
          >
            ×
          </button>
        </div>
      ))}
      <button className="tab-new" onClick={() => void api.create()} aria-label="새 탭">
        +
      </button>
    </div>
  )
}
