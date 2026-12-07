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
}) {
  const [expanded, setExpanded] = useState(false)
  return (
    <nav className="workspace-switcher" aria-label="Workspace sections">
      {views.slice(0, 2).map((view) => (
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
      <button className="view-chip more-toggle" type="button" disabled={busy}
        aria-controls="workspace-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        More
      </button>
      <div id="workspace-more" className={expanded ? 'workspace-more expanded' : 'workspace-more'}>
        {views.slice(2).map(view => (
          <button key={view.id} type="button" disabled={busy}
            className={`view-chip ${activeView === view.id ? 'view-chip-active' : ''}`}
            aria-current={activeView === view.id ? 'page' : undefined}
            onClick={() => { setExpanded(false); setActiveView(view.id) }}>
            {view.label}
          </button>
        ))}
        {adminToken ? (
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
