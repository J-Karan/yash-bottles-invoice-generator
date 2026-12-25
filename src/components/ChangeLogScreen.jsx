const changeLogEntries = [
  {
    version: '0.3.26',
    title: 'Responsive invoice history and changelog layout',
    changes: [
      'Fixed narrow desktop layouts (around 978px–1120px) where buyer names and dates wrapped sharply and the Files column clipped past the table edge.',
      'Compacted the history action buttons, prevented badges and short fields from splitting mid-word, and switched both History and Release Notes cleanly to stacked/card layouts below 1120px.',
      'Tightened read-only action button spacing and removed a redundant history refresh on read-only sign-in.',
    ],
  },
  {
    version: '0.3.25',
    title: 'Optional read-only workspace account',
    changes: [
      'Added support for a separate optional read-only sign-in configured through environment variables.',
      'Read-only accounts can browse history, preview saved invoices, and download Excel, PDF, and E-way JSON files while write, admin, and payment actions stay blocked.',
    ],
  },
  {
    version: '0.3.24',
    title: 'Runtime modernization and dependency updates',
    changes: [
      'Updated Node.js built-in module imports and replaced legacy file URL path helpers with modern ESM metadata properties.',
      'Updated Express, JSZip, Vite, the React Vite plugin, and Playwright to current compatible releases, removing the Node.js module.register() deprecation warning.',
    ],
  },
  {
    version: '0.3.23',
    title: 'Additional security hardening',
    changes: [
      'API and invoice download responses always disable browser and proxy caching regardless of URL letter casing.',
      'The default allowed origin list no longer includes local development addresses on production.',
      'Unknown addresses return a JSON Not Found response for all HTTP methods.',
      'Protected invoice downloads force file download headers and include stricter cross-origin isolation headers.',
      'Login endpoints reject non-text credential payloads and admin buyer/item requests encode identifiers safely.',
    ],
  },
  {
    version: '0.3.22',
    title: 'Security hardening',
    changes: [
      'The health check no longer reports which storage engine runs the service.',
      'Unknown addresses return a proper Not Found response instead of the app page, and unknown API addresses return a JSON error.',
      'Rate-limited logins now say how long to wait before trying again.',
      'Sign-in now takes the same time for a wrong username as for a wrong password.',
    ],
  },
  {
    version: '0.3.21',
    title: 'Invoice review, safer retries and faster history',
    changes: [
      'If prices, product details, HSN codes or buyer details change while you are preparing an invoice, review the refreshed details before saving.',
      'Retrying a save after a lost connection recovers the issued invoice. Vehicle-only edits keep the original prices and tax amounts.',
      'History checks E-way readiness for the current page. Unsaved drafts stay open when you switch tabs, and you get a warning before discarding changes.',
      'PDFs spell out large crore amounts correctly. If a character cannot be printed, saving stops before a number is issued.',
      'Sign in again after updating. Logins are now kept in the current browser tab.',
    ],
  },
  {
    version: '0.3.20',
    title: 'E-way bill bulk upload totals',
    changes: [
      'E-way JSON uses bulk format 1.1.1026 and includes the saved non-taxable amount in Other Amount so the figures add up to the issued invoice total.',
    ],
  },
  {
    version: '0.3.19',
    title: 'E-way bill quantities and taxable values',
    changes: [
      'Each saved bottle line appears once in the JSON with its physical quantity, HSN and taxable value. The export carries the full issued invoice total.',
      'Invoice history explains when the document date, delivery state, HSN or saved tax amounts prevent E-way export.',
    ],
  },
  {
    version: '0.3.18',
    title: 'Historical invoice edits and Excel totals',
    changes: [
      'Editing a vehicle or date preserves the issued prices, quantities, buyer details and totals. Changing the bag count on an existing line uses its saved price and pack size.',
      'Excel keeps fully taxable lines and rounds taxes consistently. Affected archived workbooks preserve their issued amounts when recalculated.',
      'Latest-invoice deletion now recovers its files after an interruption. The service reports ready after the invoice database opens and migrations finish.',
      'Invoice history keeps the selected page when a background refresh finishes.',
    ],
  },
  {
    version: '0.3.17',
    title: 'Login and export safeguards',
    changes: [
      'Updated dependencies and strengthened session handling for workspace and admin sign-ins.',
      'Improved validation of invoice requests and manual E-way distances.',
    ],
  },
  {
    version: '0.3.16',
    title: 'Excel Generation Formula & Value Cache Fix',
    changes: [
      'Fixed Excel invoice generation: preserved active Excel formulas while embedding exact pre-calculated values (cached results) for line amounts, taxable values, subtotals, GST, and grand totals.',
      'Ensured Excel spreadsheets display computed totals immediately across all viewers (including Protected View, mobile preview, and third-party spreadsheet viewers) without showing blank cells or 0.00.',
      'Enabled workbook calculation flags (fullCalcOnLoad, forceFullCalc) to guarantee automatic recalculation when opened in Microsoft Excel.',
    ],
  },
  {
    version: '0.3.15',
    title: 'Reliability, Concurrency & Data Integrity Fixes',
    changes: [
      'Enabled SQLite foreign key enforcement at startup and added explicit cascade cleanup for deleted invoices and buyer profiles.',
      'Synchronized unpaid payment marking with the sequential mutation queue and restricted updates strictly to the captured unpaid snapshot.',
      'Hardened PDF text rendering to safely sanitize currency symbols (₹ -> Rs.) and non-WinAnsi characters, preventing save crashes.',
      'Conditionalized CSP upgrade-insecure-requests to HTTPS contexts so local office LAN access remains functional.',
      'Normalized legacy invoice timestamps to standard ISO format and replaced INSERT OR REPLACE with ON CONFLICT updates to preserve sequence integrity.',
      'Cleared all template columns A–J in empty invoice lines, preventing residue from persisting in Excel artifacts.',
      'Enhanced rate limiting to reset attempt counters upon successful authentication, preventing legitimate lockouts.',
      'Added beforeunload unsaved draft protections to the main invoice workspace and preserved history pagination across actions.',
      'Optimized history file availability checks with asynchronous non-blocking I/O and reused shared database connections for E-way readiness.',
    ],
  },
  {
    version: '0.3.14',
    title: 'Latest Invoice Delete Rule & Form Spacing',
    changes: [
      'Delete is available only for the latest invoice in the newest financial year; older financial years are protected in both the history view and server.',
      'The invoice form now ends after its save action instead of stretching to match a taller preview.',
    ],
  },
  {
    version: '0.3.13',
    title: 'Safer Editing & Mobile Workspace',
    changes: [
      'Saved invoices lock their fields and downloads to the saved values. Choose Edit saved invoice to regenerate, or Start new invoice for a new number.',
      'Invoice fields and navigation stay locked while a save is in progress, preventing accidental repeat submissions.',
      'Logging out clears drafts and private workspace state. Expired workspace sessions during admin actions return to the main login.',
      'Buyer and item edits now offer Save and continue, Discard changes, or Keep editing before leaving or selecting another record.',
      'Mobile item rows are shorter, calculations expand on demand, and the total and save action stay visible while scrolling the form.',
      'Mobile previews are optional, and historical previews wrap billing and delivery details with horizontal scrolling limited to the item table.',
      'Failed master loading offers Retry and prevents invoice generation until buyers and items are available.',
      'Invoice history now searches the full archive and provides pages of 50 records, while protecting older invoices from deletion.',
      'Improved modal keyboard focus, mobile admin editor focus, error announcements, and service-fee labels.',
    ],
  },
  {
    version: '0.3.12',
    title: 'Invoice Save Safety & Historical Accuracy',
    changes: [
      'Simultaneous invoice saves now receive separate numbers without overwriting another invoice.',
      'Failed Excel/PDF publication restores the previous invoice and files, with recovery after an interrupted save.',
      'Moving an invoice to another month removes its obsolete Excel and PDF files after a successful save.',
      'Historical previews and E-way exports now retain saved buyer and delivery details when masters change.',
      'Legacy billing addresses are frozen from available master data during this update; previously changed addresses cannot be reconstructed.',
      'Deployment tests now use synthetic data in a temporary database, keeping real invoices untouched.',
    ],
  },
  {
    version: '0.3.11',
    title: 'E-Way Distance Input & Enter Key Polish',
    changes: [
      'Fixed E-way distance input unmounting mid-typing: the distance input box now stays mounted when typing multi-digit distances.',
      'Added Enter key support inside the distance input box so pressing Enter directly triggers E-way JSON generation and download.',
      'Patched npm security advisories across local and production dependencies.',
    ],
  },
  {
    version: '0.3.10',
    title: 'Default E-way Bill Distance for B008',
    changes: [
      'Added default E-way Bill transport distance of 250 km for buyer B008 (Campet Bottles Private Limited).',
      'Updated startup operational defaults seeding so newly configured E-way distances apply automatically to existing databases.',
    ],
  },
  {
    version: '0.3.9',
    title: 'History Action Layout Polish',
    changes: [
      'The Edit button now stretches across the full action row on invoices without a Delete button, removing the empty gap in both desktop and mobile views.',
      'The version pill is no longer hidden on small screens, so the changelog stays reachable from phones and tablets after logging in.',
    ],
  },
  {
    version: '0.3.8',
    title: 'Hide Delete on Protected Invoices',
    changes: [
      'Removed the Delete button entirely from invoices that cannot be deleted, instead of showing a disabled button that still looked clickable.',
      'Delete now appears only on the latest invoice of each financial year, matching what the server actually allows.',
      'Added a UI regression test proving older invoices render without a Delete action.',
    ],
  },
  {
    version: '0.3.7',
    title: 'UI/UX Bug-Fix & Accessibility Pass',
    changes: [
      'Delete is now disabled on invoices that cannot be deleted, instead of failing after the confirmation dialog; only the latest invoice of each financial year stays actionable.',
      'A too-short or too-long vehicle number now gets a clear length message, and the field validates format directly in the browser before submitting.',
      'Form errors scroll into view and announce to screen readers, so a failed generate is never invisible below the fold.',
      'The live preview now uses the same per-line rounding as the server, removing rare one-paisa differences against saved invoices.',
      'An expired login session now returns you to the login screen with an explanation instead of leaving dead buttons and scattered errors.',
      'The changelog is now reachable after login from the version pill in the workspace header, and deleting an invoice shows a confirmation toast.',
      'Accessibility polish: proper page heading, navigation landmark with current-view marker, larger touch targets on mobile history actions, cleaner screen-reader names for password fields, and singular/plural bag labels.',
    ],
  },
  {
    version: '0.3.6',
    title: 'Proxy-Aware Rate Limiting & Startup Hardening',
    changes: [
      'Enabled Express trust proxy for the loopback reverse proxy, so login rate limits now apply per real client instead of treating everyone behind Caddy as one shared address.',
      'Added a regression test proving repeated failed logins from one client cannot lock other clients out.',
      'Set a 5-second SQLite busy timeout on the E-way module\'s own database connections to prevent lock errors under concurrent writes.',
      'Made the E-way readiness, E-way bulk JSON, and mark-paid endpoints wait for database initialization before serving requests issued right after startup.',
    ],
  },
  {
    version: '0.3.5',
    title: 'Clean Dev Audit & Toolchain Patch',
    changes: [
      'Updated Vite and concurrently to patched dev-tooling versions so the full npm audit is clean.',
      'Made the Node test runner execute files sequentially to remove SQLite initialization races.',
      'Kept the production app on the same UX, E-way distance, preview modal, validation, and deploy safety improvements from v0.3.4.',
      'Re-ran backend, build, UI, browser smoke, and Nyx deployment verification after the dependency patch.',
    ],
  },
  {
    version: '0.3.4',
    title: 'UX, E-way Distance & Safety Polish',
    changes: [
      'Added a guided distance entry path for E-way JSON when an invoice is otherwise ready but missing transport distance.',
      'Improved Invoice History actions so preview, edit, delete, and file exports are easier to scan and less error-prone.',
      'Added keyboard focus trapping to the Invoice History preview modal for a safer accessible dialog experience.',
      'Fixed a stale CSS token in the delete confirmation detail panel.',
      'Tightened request validation, protected E-way download filenames, and preserved SQLite during Nyx deploy backups.',
    ],
  },
  {
    version: '0.3.3',
    title: 'Clean Legacy Bags & Separators (Inconsistencies Fix)',
    changes: [
      'Resolved rendering inconsistencies inside the Invoice History Preview Modal regarding item quantity, bags, and separators.',
      'Optimised the backend repository to parse legacy bags/bottles-per-bag values from description snapshots using a universal regex when legacy columns are zero.',
      'Dynamically stripped parsed inline bag metadata from returned description titles to avoid duplicate display in previews.',
      'Rendered a unified high-fidelity "Bags x" subtitle under item description titles using a consistent " x " separator.',
      'Bumped system release version to v0.3.3.',
    ],
  },
  {
    version: '0.3.2',
    title: 'Historical Preview Fix (Unknown Item Bug)',
    changes: [
      'Fixed a high-fidelity rendering bug where previewing historical and legacy invoices displayed "Unknown Item" and ₹0.00.',
      'Enforced rendering of actual saved snapshot items and invoice totals directly from the database instead of trying to dynamically recalculate them on the fly.',
      'Ensured absolute database integrity for old records while preserving real-time preview calculations for new unsaved invoices.',
      'Bumped system release version to v0.3.2.',
    ],
  },
  {
    version: '0.3.1',
    title: 'Eliminate God-Files (Split invoice-core.js)',
    changes: [
      'Extracted database CRUD helper methods, mappers, normalizers, and ship-to resolution helpers from the server-side god-file invoice-core.js into a dedicated, clean invoice-repository.js repository module.',
      'Implemented clean, modular delegation to prevent duplicate database operations and circular dependencies.',
      'Bumped system release version to v0.3.1.',
    ],
  },
  {
    version: '0.3.0',
    title: 'Calculation engine refactoring',
    changes: [
      'Centralized CGST, SGST, quantity, and total calculations into a single source of truth helper function in invoice-utils.js.',
      'Refactored workspace and preview modal to use the centralized calculations, reducing duplicate code.',
      'Bumped system release version to v0.3.0.',
    ],
  },
  {
    version: '0.2.1',
    title: 'Modal layout refinement',
    changes: [
      'Added card padding to the invoice history preview modal to prevent title text clipping.',
      'Bumped system release version to v0.2.1.',
    ],
  },
  {
    version: '0.2.0',
    title: 'Table layout refinement',
    changes: [
      'Prevented awkward text wrapping in history table column headers (e.g. Lines, Vehicle).',
      'Bumped system release version to v0.2.0.',
    ],
  },
  {
    version: '0.1.9',
    title: 'Invoice History Preview',
    changes: [
      'Added a read-only high-fidelity Invoice Preview Modal inside the Invoice History tab.',
      'Optimized real-time calculations matching the main invoice creation engine.',
      'Redesigned the history actions panel into a balanced 3-row grid layout.',
    ],
  },
  {
    version: '0.1.8',
    title: 'UI/UX bug fixes',
    changes: [
      'Fixed download grid alignment shifts in history when Excel or PDF files are missing.',
      'Prevented numeric scroll wheel increments on Number of Bags fields.',
      'Mitigated horizontal scrolling by upgrading responsive layout threshold to 960px.',
      'Improved legibility contrast for locked date inputs to meet accessibility standards.',
      'Added early E-way distance warning banner inside the invoice creation form.',
      'Integrated a fast "Clear Search" button inside the invoice history filters.',
    ],
  },
  {
    version: '0.1.7',
    title: 'Vehicle entry update',
    changes: [
      'Kept vehicle number required while removing the strict format validation.',
      'Removed the vehicle format helper text from the invoice form.',
    ],
  },
  {
    version: '0.1.6',
    title: 'Workspace header polish',
    changes: [
      'Added a cleaner branded workspace header with a subtitle and version pill.',
      'Kept the header compact without restoring the buyer, item, or row metrics.',
    ],
  },
  {
    version: '0.1.5',
    title: 'Workspace alignment update',
    changes: [
      'Improved workspace header and preview panel alignment.',
      'Removed the top-bar metrics from the logged-in workspace.',
      'Let the page handle invoice preview scrolling naturally.',
    ],
  },
  {
    version: '0.1.4',
    title: 'Workspace polish',
    changes: [
      'Updated typography and interactive feedback for daily use.',
      'Added accessible modal keyboard behavior and invoice success notifications.',
      'Replaced the large workspace hero with a compact summary bar.',
    ],
  },
  {
    version: '0.1.3',
    title: 'Changelog layout update',
    changes: [
      'Improved changelog scrolling and layout.',
      'Kept the update history controls visible while reading release notes.',
    ],
  },
  {
    version: '0.1.2',
    title: 'Stability update',
    changes: [
      'Made invoice generation publish files only after the invoice record is safely saved.',
      'Added rate validation to prevent negative taxable values.',
      'Fixed India-time invoice dates and date-only display across the app.',
    ],
  },
  {
    version: '0.1.1',
    title: 'Software update',
    changes: [
      'Added a version link to the login page.',
      'Added this changelog page for update history.',
      'Kept invoice history total amounts on one line in the desktop table.',
    ],
  },
  {
    version: '0.1.0',
    title: 'Initial workspace release',
    changes: [
      'Invoice generation with protected Excel and PDF downloads.',
      'E-way JSON support for generated invoice data.',
      'SQLite-backed buyer and item master data management.',
      'Invoice history, payment tracking, and admin-protected maintenance tools.',
    ],
  },
]

function ChangeLogScreen({ appVersion, onBackToLogin, backLabel = 'Back to login' }) {
  const latestEntry = changeLogEntries[0]

  return (
    <main className="login-shell changelog-page">
      <section className="changelog-shell">
        <aside className="changelog-hero">
          <div className="changelog-hero-top">
            <p className="eyebrow">Yash Bottles</p>
            <span>Latest</span>
          </div>

          <div className="changelog-title-block">
            <h1>Release notes</h1>
            <p>Track each software update for the invoice workspace.</p>
          </div>

          <div className="changelog-summary-grid" aria-label="Changelog summary">
            <div>
              <span>Current version</span>
              <strong>{appVersion}</strong>
            </div>
            <div>
              <span>Total updates</span>
              <strong>{changeLogEntries.length}</strong>
            </div>
            <div>
              <span>Latest update</span>
              <strong>{latestEntry.title}</strong>
            </div>
          </div>
        </aside>

        <section className="changelog-panel" aria-labelledby="changelog-title">
          <div className="panel-header panel-header-row">
            <div>
              <h2 id="changelog-title">Update history</h2>
              <p>Versioned notes for user-facing updates.</p>
            </div>
            <button className="secondary-button changelog-back" type="button" onClick={onBackToLogin}>
              {backLabel}
            </button>
          </div>

          <div className="changelog-timeline">
            {changeLogEntries.map((entry, index) => (
              <article className="changelog-entry" key={entry.version}>
                <div className="changelog-marker" aria-hidden="true" />
                <div className="changelog-entry-body">
                  <div className="changelog-entry-head">
                    <div>
                      <span>Version {entry.version}</span>
                      <h3>{entry.title}</h3>
                    </div>
                    {index === 0 ? <strong className="changelog-latest-pill">Current</strong> : null}
                  </div>
                  <ul>
                    {entry.changes.map((change) => (
                      <li key={change}>{change}</li>
                    ))}
                  </ul>
                </div>
              </article>
            ))}
          </div>
        </section>
      </section>
    </main>
  )
}

export { ChangeLogScreen }
