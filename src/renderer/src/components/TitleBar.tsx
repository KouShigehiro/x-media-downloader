import { useApp, TabKey } from '@renderer/lib/store'

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'home', label: '主页' },
  { key: 'new', label: '新建任务' },
  { key: 'live', label: 'Live' },
  { key: 'tasks', label: '任务' },
  { key: 'library', label: '媒体库' },
  { key: 'settings', label: '设置' }
]

export default function TitleBar(): JSX.Element {
  const tab = useApp((s) => s.tab)
  const setTab = useApp((s) => s.setTab)

  return (
    <div className="titlebar">
      <div className="brand">
        <span className="dot" />
        <span>X 媒体下载器</span>
      </div>
      <div className="tabs">
        {TABS.map((t) => (
          <button
            key={t.key}
            className={`tab focusable ${tab === t.key ? 'active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            <span className="tab-label">{t.label}</span>
          </button>
        ))}
      </div>
      <div className="window-controls">
        <button className="wc-btn min" title="最小化" onClick={() => window.api.window.minimize()} />
        <button className="wc-btn max" title="最大化" onClick={() => window.api.window.toggleMaximize()} />
        <button className="wc-btn close" title="关闭" onClick={() => window.api.window.close()} />
      </div>
    </div>
  )
}
