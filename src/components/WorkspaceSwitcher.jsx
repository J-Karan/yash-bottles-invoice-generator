import { useState } from 'react'

const views = [
  { id: 'invoice', label: 'Invoice Workspace', shortLabel: 'Invoice' },
  { id: 'history', label: 'Invoice History', shortLabel: 'History' },
  { id: 'buyers', label: 'Manage Buyers' },
  { id: 'items', label: 'Manage Items' },
]

function WorkspaceSwitcher({
  activeView,
  setActiveView,
  adminToken,
  onAdminLogout,
  onAppLogout,
  busy = false,
  readOnly = false,
}) {
  const [expanded, setExpanded] = useState(false)
  const primaryViews = readOnly ? views.slice(1, 2) : views.slice(0, 2)
  const secondaryViews = readOnly ? [] : views.slice(2)
  return (
    <nav className="workspace-switcher" aria-label="Workspace sections">
      {primaryViews.map((view) => (
        <button
          key={view.id}
          className={`view-chip ${activeView === view.id ? 'view-chip-active' : ''}`}
          type="button"
          disabled={busy}
          aria-current={activeView === view.id ? 'page' : undefined}
          onClick={() => setActiveView(view.id)}
        >
          <span className="wide-label">{view.label}</span>
          <span className="short-label">{view.shortLabel}</span>
        </button>
      ))}
      {readOnly ? <span className="payment-pill payment-pill-paid">Read-only</span> : null}
      {secondaryViews.length ? (
        <button className="view-chip more-toggle" type="button" disabled={busy}
          aria-controls="workspace-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          More
        </button>
      ) : null}
      <div id="workspace-more" className={expanded || readOnly ? 'workspace-more expanded' : 'workspace-more'}>
        {secondaryViews.map(view => (
          <button key={view.id} type="button" disabled={busy}
            className={`view-chip ${activeView === view.id ? 'view-chip-active' : ''}`}
            aria-current={activeView === view.id ? 'page' : undefined}
            onClick={() => { setExpanded(false); setActiveView(view.id) }}>
            {view.label}
          </button>
        ))}
        {!readOnly && adminToken ? (
          <button className="view-chip" type="button" disabled={busy} onClick={onAdminLogout}>
            Log Out Admin
          </button>
        ) : null}
        <button className="view-chip" type="button" disabled={busy} onClick={onAppLogout}>
          Log Out
        </button>
      </div>
    </nav>
  )
}

export { WorkspaceSwitcher }
