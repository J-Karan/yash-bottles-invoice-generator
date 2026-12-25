# EWB Invoice System - AI Agent Handoff

Last updated: 2026-12-20 IST.

## Start here

**0.3.26 is deployed.** On 25 December 2026, local `main`, `origin/main` and Nyx
all pointed at `52ad569`. It fixes the narrow-desktop responsive history table
and changelog layout around `978px`–`1120px` (replacing `overflow-wrap:
anywhere` on `.panel`, compacting `.history-downloads` from `394px` to `224px`,
switching both History and Changelog cleanly to card/stacked layouts at
`<= 1120px`), tightens read-only action spacing, and removes the redundant
history refresh on read-only sign-in. The preceding release was `0.3.25` at
`758ea56`. Check the live revision again before relying on this snapshot.

Read this file, `README.md`, `package.json` and the affected source. Prefer the
current implementation when they differ. The in-app release history lives in
`src/components/ChangeLogScreen.jsx`. The sections below describe the deployed
release, its invariants and the checks performed at cutover.

## Hard Rules

- Do not commit `.env`, database files, generated invoices, logs, backups, or raw secrets.
- Do not write actual passwords or secret values into this file, `README.md`, tests, commits,
  issue text, screenshots, or chat summaries.
- The authoritative production configuration is the Nyx systemd environment file. Keep local `secrets.md` private and Git-ignored.
- Production invoice data is private. Read it only when needed, summarize counts and shape,
  and avoid copying buyer/item/invoice details into docs unless explicitly required.
- Generated Excel/PDF files are runtime artifacts, not source files.
- Before an approved deployment, verify a fresh offline snapshot of SQLite, both
  master CSVs and generated files. Never overwrite or prune existing backups.
- Use synthetic fixtures in a disposable runtime for all tests. Do not exercise
  invoice creation, payment, deletion or admin changes against production.
- Latest invoice deletion must remain gapless and latest-only.
- If touching invoice math, numbering, payment, auth, export, or E-way behavior, run tests
  before declaring the work done.

## Project Purpose

Yash Bottles EWB Invoice System is a lightweight tax invoice generator for Yash Bottles.
It supports office LAN usage on Windows and production usage on Nyx at:

- `https://invoice.yashbottles.in`

Core behavior:

- Generates GST tax invoices with 18 percent GST, split as 9 percent CGST and 9 percent SGST.
- Maintains financial-year-scoped invoice numbering in the form `NNN/YYYY-YY`.
- Resets invoice numbering every April 1.
- Produces both Excel files from a styled template and vector PDF invoices.
- Stores buyers, items, ship-to profiles, invoice history, payment status, and E-way data in SQLite.
- Supports E-way bill readiness checks and bulk JSON export.
- Tracks service fee/payment clearing for unpaid invoices.
- Runs local LAN through `start-lan-server.bat` and production through systemd on Nyx.

## Stack And Commands

Package:

- Name: `invoice-web-app`
- Version: `0.3.26`
- Module type: ESM
- Required Node engine: `>=22.13.0`

Important commands:

- `npm run dev`: server and Vite client together.
- `npm run dev:server`: Express server only.
- `npm run dev:client`: Vite client only.
- `npm run build`: production frontend build.
- `npm start`: start `server/index.js`.
- `npm test` runs `scripts/run-tests.mjs` with a temporary runtime, synthetic
  masters and serial test files. Use this wrapper for database tests.
- `npm run test:ui`: Playwright UI regression suite through `scripts/run-ui-tests.mjs`.

Top-level dependencies used by the app:

- Server/export: `express`, `cors`, `csv-parse`, `exceljs`, `jszip`, `pdf-lib`.
- Frontend: `react`, `react-dom`, `vite`, `@vitejs/plugin-react`.
- Testing/dev: `@playwright/test`, `concurrently`, Babel parser/traverse helpers.

Use `npm ci` with the lockfile in a clean checkout. Keep the ExcelJS dependency
overrides covered by actual workbook tests. See Verification Results below.

## Directory Map

- `server/`: Express API, auth, SQLite, invoice generation, payment, E-way logic.
- `src/`: React app and UI components.
- `tests/`: Playwright UI tests.
- `scripts/` contains the test wrappers and offline backup utility.
- `data/templates/Invoice Temp.xlsx`: committed Excel template.
- `data/masters/.gitkeep`: keeps the private masters folder shape.
- `data/masters/*.csv`: private runtime masters, ignored by git.
- `data/invoice-app.sqlite`: private runtime SQLite database, ignored by git.
- `generated/`: private generated Excel/PDF invoices, ignored by git.
- `dist/`: Vite build output, ignored by git.
- `test-results/` and `playwright-report/`: ignored test output.
- `deploy-nyx.ps1`: Windows-side Nyx deployment script.
- `start-lan-server.bat`: Windows office LAN launcher.
- `.env.example`: placeholder-only environment example.

## Secrets And Credentials

Nyx loads `/home/ubuntu/ewb-invoice-system-git/.env` through the `ewb-invoice`
systemd unit. Owner `ubuntu:ubuntu` and mode `600` were verified on 15 December.
Use the host file for authorized changes. Never print it or copy its values to
documentation, test fixtures, command arguments, client bundles or Git.

- Startup requires nonempty `APP_PASSWORD`, `ADMIN_PASSWORD` and `PAYMENT_PASSWORD`.
  Nyx also sets `APP_USERNAME`, `HOST`, `PORT` and `INVOICE_SERVICE_FEE`.
- Optional settings include `CORS_ORIGIN`, `JSON_BODY_LIMIT`, `EWAY_MIN_HSN_DIGITS`,
  `INVOICE_RUNTIME_DIR`, `TLS_CERT_FILE`, `TLS_KEY_FILE`, and the paired
  `READONLY_USERNAME`/`READONLY_PASSWORD` (both must be set together and
  `READONLY_USERNAME` must differ from `APP_USERNAME`). See `server/config.js`,
  `server/app.js` and `server/input-validation.js` for defaults.
- After an authorized rotation, maintain mode `600`, restart the service and
  verify both health endpoints. A restart clears sessions. Record only the
  verification outcome. An environment file timestamp cannot prove rotation.

## Server Architecture

Entry point:

- `server/index.js`: starts the app.
- `server/app.js`: Express app, security headers, CORS, JSON parsing, auth gates, API routes,
  static `dist` serving, and error handling.

Configuration:

- `server/config.js`: paths, `HOST`, `PORT`, required secrets, `INVOICE_SERVICE_FEE`,
  `maxLineItems = 8`.
- The default host is `127.0.0.1`. Direct network listeners require both TLS files.

Auth and security:

- `server/app-session.js`: app login session, 12-hour sliding in-memory sessions (each
  authenticated request extends expiry by 12 hours from now).
- `server/admin-session.js`: admin session, 8-hour sliding in-memory sessions.
- `server/rate-limit.js`: in-memory rate limiting keyed by `req.ip` + path. App login
  10 attempts / 15 min, admin login 8 / 15 min, payment 5 / 15 min.
- Express trusts loopback proxies. Caddy terminates HTTPS and forwards to the
  local listener. API and download responses use `Cache-Control: no-store`.
- The browser uses tab-scoped `sessionStorage` and removes legacy persistent
  tokens on startup. The app sends `X-Invoice-Session`. Admin requests also
  send a bearer token bound to that app session. App logout revokes both.
- `server/secret-utils.js`: timing-safe secret comparison.
- Keep `safeExcelText` in `server/excel-generator.js` and field validation in `server/input-validation.js` covered by regression tests.

Invoice core:

- `server/invoice-core.js`: startup initialization, directories, DB schema, migrations,
  seeding, invoice payload building, generation flow, file rename/save flow.
- `server/invoice-repository.js`: SQL CRUD, transactions, history, payment summary,
  latest-only deletion, master data operations, ship-to profiles.
- `server/invoice-rules.js`: financial year logic, line calculations, GST totals, rounding,
  max bags guard.
- `server/excel-generator.js`: ExcelJS template mutation.
- `server/pdf-generator.js`: vector PDF generation with `pdf-lib`.
- `server/eway-core.js`: E-way readiness and bulk JSON export.

Frontend:

- `src/App.jsx`: main app state, app login, API wrapper, navigation, invoice creation,
  history, admin panels, payment modal, E-way flows.
- `src/invoice-utils.js` handles previews. `src/invoice-money.js` shares GST
  rounding and the invoice review comparison with the server.
- `src/hooks/useEwayReadiness.jsx` cancels superseded readiness requests.
  `src/components/InvoiceHistory.jsx` shares desktop and mobile actions.
- Switching views keeps the in-memory draft. Dirty drafts require confirmation
  before replacement, reset or logout. Browser close warnings are best-effort.
  Reload and session expiry can lose unsaved work. The save toast respects reduced motion.
- `src/components/`: history, edit, preview, payment, admin, toast, changelog screens.
- `src/hooks/`: E-way readiness and supporting UI hooks.

## Database And Runtime Data

The runtime root defaults to the project directory. `INVOICE_RUNTIME_DIR`
overrides it. SQLite lives at `data/invoice-app.sqlite`. Startup enables WAL,
foreign keys and a 5-second busy timeout. The `invoice_lines_by_invoice` index
covers invoice number and line index.

| Tables | Responsibility |
| --- | --- |
| `buyers`, `buyer_ship_to_options`, `items` | Current masters and delivery options |
| `invoices`, `invoice_lines` | Issued headers, payment fields and line snapshots joined by invoice number |
| `invoice_sequences` | Next serial for each financial year |
| `app_settings` | Migration markers, publication markers and creation receipts |
| `eway_invoice_distances`, `eway_buyer_distances`, `eway_ambiguous_buyer_distances` | Distance lookup and ambiguity tracking |

### Write safety and crash recovery

1. `server/runtime-lock.js` holds a SQLite write transaction on the separate
   `data/invoice-writer.sqlite` file for the life of the writer. A second writer
   or backup must fail before recovery. Never remove the lock file to bypass a busy runtime.
2. `server/invoice-mutations.js` serializes issuance, edits, deletion and payment
   writes. `server/invoice-repository.js` supplies shared transaction and invoice
   number helpers. Startup awaits database initialization before listening.
3. `server/invoice-publication.js` journals staged files under
   `data/invoice-publications/`. Recovery restores prior files for uncommitted
   changes and finishes cleanup for committed changes. Keep manifests and backups
   together. Never manually clear a pending journal.
4. Startup can run migrations and targeted Excel repairs. Treat starting the
   application against any existing runtime as a write operation. Inspect pending
   work and check backup integrity before an approved production restart.

## Invoice Rules

See `server/invoice-rules.js`, `server/invoice-core.js` and `src/invoice-money.js`.

Financial year:

- April through March.
- `deriveFinancialYearSuffix()` returns `YYYY-YY`.
- Invoice display number is `NNN/YYYY-YY`.
- Invoice key is normalized as `NNN-YYYY-YY`.

Line calculation:

- `bags` must be finite and greater than zero for new invoices.
- Maximum 8 lines and 100,000 bags per line. Pack size must be a positive integer.
- `quantity = bags * bottles_per_bag`
- `taxable_rate = gross_rate - non_taxable_rate`
- `amount = quantity * gross_rate`
- `non_taxable_value = quantity * non_taxable_rate`
- `taxable_value = quantity * taxable_rate`
- Monetary values round to 2 decimals using `roundCurrency`.

Totals:

- `cgst = taxable_value * 0.09`
- `sgst = taxable_value * 0.09`
- `taxable_after_gst = taxable_value + cgst + sgst`
- `total = non_taxable_value + taxable_after_gst`

Round each GST component separately to paise using `gstComponent`. For example,
a taxable amount of 26.50 produces 2.39 CGST and 2.39 SGST, for a total of 31.28.
Do not recalculate an unchanged historical tax snapshot. Billing that requires
IGST review must not silently use the local tax split.

### Review, retries and historical edits

- Creation uses a stable `requestId` and the reviewed payload. Retry the same
  request after a lost response. A changed or deleted receipt conflicts.
- The server compares buyer, destination, item code, description, HSN, rates,
  pack size, quantity and totals with the review. On a stale review, refresh
  the masters and have the operator inspect the invoice before resubmitting.
- Edits and latest-only deletion require the saved revision. Payment marking
  requires the payment password and reviewed batch revision. A stale revision
  must fail even if a replacement has the same number or fee.
- Preserve the original financial year on edits. A successful month change
  retires the old files. Use saved line indices to distinguish duplicate items.
  Changed quantities use the original pack and price. Added or replaced lines
  use the current master. Never invent a missing legacy pack size.
- Billing and shipping snapshots are historical. A legacy address filled from
  the master during migration cannot reconstruct facts that were never stored.
- Preview saved lines and totals from the issued snapshot. Keep legacy
  zero-bag and zero-pack rows readable.

## API Surface

`server/app.js` defines these routes relative to `/api`. Check the route
middleware when changing permissions.

| Access | Routes |
| --- | --- |
| Public | `GET /health`, `POST /auth/login` |
| App session | `GET /auth/session`, `POST /auth/logout`, `GET /masters`, `POST /admin/login` |
| App and admin sessions | `GET /admin/session`, `POST /admin/logout`, buyer and item list/create/update/delete |
| App session | `POST /invoices/generate`, `GET /invoices/history`, `GET` or `DELETE /invoices/:invoiceKey` |
| App session and payment confirmation | `POST /invoices/mark-paid` |
| App session | `GET /eway/readiness`, `GET /eway/invoices/:invoiceKey/bulk-json` |

Protected Excel and PDF downloads use `/downloads/excel/` and `/downloads/pdf/`
outside the API prefix. History supports server-side search, offset and limit.
The UI requests 50 records per page.

## Excel And PDF Output

- Use the tracked `data/templates/Invoice Temp.xlsx` template. ExcelJS writes
  item rows 13–20, formulas and cached values. Test fully taxable and mixed
  invoices, zero non-taxable rates, formula injection and rounding.
- `server/repair-excel.js` checks arithmetic and old formula markers before
  rewriting affected workbooks. Never run it as a diagnostic on production.
- `server/pdf-generator.js` uses Helvetica and WinAnsi. Supported accents are
  retained and the rupee sign prints as `Rs.`. Unsupported characters, including
  Devanagari, stop publication with a Unicode code point. Keep legal names intact.
  `server/invoice-formatting.js` spells out large crore totals and paise.
- New saves and historical regeneration stage both files before publication.
  If PDF rendering fails, existing Excel and PDF files must remain unchanged.
- Expected paths are `generated/excel/<FY>/<MM-MonthName>/<invoiceKey>.xlsx`
  and `generated/pdf/<FY>/<MM-MonthName>/<invoiceKey>.pdf`.

## E-way Behavior

- `server/eway-core.js` normally shares the initialized SQLite connection.
  The standalone fallback uses a 5-second busy timeout and closes after use.
- Repeat `key` on the readiness request for the current page and the open
  saved invoice, up to 51 keys. The summary covers the matching records.
  Omitting the key filter returns the entire archive for legacy callers.
- Bulk format `1.1.1026` emits each saved line once. `totalValue` carries the
  taxable amount, `OthValue` the non-taxable amount and `totInvValue` the
  issued total. Check saved GST, destination, product details and line totals.
- The implementation blocks future dates and dates older than 180 days.
  HSN accepts nonzero 4-, 6- or 8-digit codes subject to the configured
  minimum of 4 or 6. Nyx uses the default minimum of 4. This is format
  validation. Classification and portal acceptance require separate verification.
- Respect bill-to and ship-to differences and ambiguous routes. Manual distance
  must be 1–4,000 km. Pass the matching distance revision and refresh stale data.
  Recheck the official NIC references linked from README before changing rules.

## Nyx Production Deployment

Verified on 20 December 2026 after the 0.3.22 cutover. Treat these as
observations at that time.

| Setting | Observed value |
| --- | --- |
| SSH alias and checkout | `nyx`, `/home/ubuntu/ewb-invoice-system-git` |
| Release | `main` at `52ad569`, version `0.3.26` |
| Runtime | Node `22.23.4`, npm `10.9.9` |
| Services | `ewb-invoice` and `caddy` active under systemd |
| Traffic | `https://invoice.yashbottles.in` through Caddy to `127.0.0.1:5000` |
| Health | Loopback and public `/api/health` returned HTTP 200 with `{ "ok": true }` |
| Caddy | `/etc/caddy/Caddyfile` adds `header -Via` and explicit port-80 redirects to the canonical HTTPS host; prior config kept at `Caddyfile.bak-20261220` |

Read-only checks from Nyx include `git status --short --branch`,
`git rev-parse --short HEAD`, `systemctl is-active ewb-invoice caddy`,
`curl -fsS http://127.0.0.1:5000/api/health` and
`curl -fsS https://invoice.yashbottles.in/api/health`. A healthy endpoint
alone cannot confirm which frontend bundle is being served.

## Deployment Flow

Deploy only with separate authorization. The approved 0.3.21 cutover is complete.
Do not rerun a deployment to verify it.

1. Read `README.md`, inspect both Git workspaces and verify the intended release.
   Update both package manifests and the in-app changelog for user-facing releases.
   Keep private runtime files and local tooling out of the commit.
2. Run a clean install, tests, build and Playwright using synthetic fixtures.
   Check the exact Git tree and pinned remote revision. Plan downtime and rollback.
3. Inspect startup migration markers, journal state and possible workbook repairs
   before stopping the service. Stop if unapproved changes are predicted.
4. Pause writers, create a fresh backup and verify its database, masters and files
   before applying the release. See the backup section below.
5. Verify service readiness, public HTTPS, served version, unauthenticated access
   controls and business-data equality. Avoid live invoice writes as smoke tests.

**Script behavior.** `deploy-nyx.ps1` requires clean Git status, runs local checks,
optionally pushes with `-Push`, and verifies the fetched revision. It stops the
service for the backup and requests a restart on backup failure. It starts the
previous service again before fast-forwarding and running the remote install,
build and tests. It then restarts the service and checks loopback health.
It does not automatically roll back a failed release or verify data equality.

**0.3.21 cutover.** The release used a separate staged Linux build and tests
before downtime. The previous build was retained for rollback. The service
remained stopped through backup verification and code activation. The approved
technical changes were the invoice-line index and a separate writer-lock file.
Do not roll back a database or overwrite invoices as part of a code rollback.

## Backups And Google Drive Sync

The verified release snapshot is under
`/home/ubuntu/ewb-private-backups/masters/pre-deploy-20261225-143304/`
(0.3.26 cutover). The completion marker was verified on 25 December.
Preserve prior backups.

- With all writers stopped, `node scripts/backup.mjs RUNTIME NEW_BACKUP_DIR`
  requires a fresh destination under an existing parent outside the runtime.
  It takes the writer lock, refuses pending publications and creates a SQLite
  snapshot with integrity and foreign-key checks, both CSVs and `generated.tar.gz`.
  Only a completed run writes `COMPLETE`. Verify contents independently.
- For an authorized restore drill, use a new isolated runtime, matching release
  and template. Place SQLite under `data/`, the CSVs under `data/masters/` and
  extract the archive at the runtime root. Use synthetic data for routine tests.
  Never point restoration commands at an existing production directory.
- The separate daily backup uses `ewb-backup.timer` and `ewb-backup.service`
  in system scope, with `/home/ubuntu/backup-ewb.sh` and
  `/home/ubuntu/backups/ewb/`. The timer was active and its next run was
  scheduled for 02:30 UTC on 16 December 2026.
- Google Drive sync runs under the `ubuntu` user. Check
  `systemctl --user is-active generated-gdrive-watch.service generated-gdrive-sync.timer`.
  Both were active. The last reported result of `generated-gdrive-sync.service`
  was success. The scripts are `/home/ubuntu/bin/watch-generated-and-sync.sh`
  and `/home/ubuntu/bin/sync-generated-to-gdrive.sh`. A successful unit result
  does not establish that every remote file matches. Cloud contents and
  retention were not reverified at cutover.

## Local Office LAN Launcher

`start-lan-server.bat` defaults to loopback HTTP on port 5000. For direct LAN
HTTPS set both `TLS_CERT_FILE` and `TLS_KEY_FILE` to trusted PEM files outside
the checkout. With both set, the launcher defaults to `0.0.0.0`. Use the
hostname or IP covered by the certificate. The launcher leaves occupied ports
alone and tries a fallback port. The writer lock still permits one server per
runtime. On Nyx, keep the backend on loopback behind Caddy.

## Verification Results

Release evidence from 15 December 2026, before this documentation update.

| Check | Result |
| --- | --- |
| Clean local archive | 98 automated checks passed, 36 Playwright checks passed, build passed |
| Dependency audit | Clean install reported zero known vulnerabilities at release time |
| Staged Nyx release | 98 automated checks passed and Linux build passed |
| Production comparison | All 10 business tables matched the offline snapshot, including 89 invoices and 193 lines |
| Files | Both master CSVs, 89 Excel workbooks and 89 PDFs matched byte-for-byte |
| Access | Public health, page and frontend bundle returned 200. Anonymous session check returned 401 |

These counts are a cutover snapshot. Never use them as a target for current data.

### Regression checks by area

- `server/financial-integrity.test.js` checks GST ties, amounts in words, retries
  and saved values. `server/release-integrity.test.js` checks review conflicts,
  API edits, migrations and recovery.
- `server/invoice-safety.test.js` covers failed publication, historical file
  preservation and deletion. `server/runtime-safety.test.js` covers the writer
  lock, crash restart and synthetic backup restoration.
- `server/eway-export.test.js` checks export rules and scoped readiness.
  `tests/ui/invoice-roundtrip.spec.js` exercises the real API in isolation.
  `tests/ui/invoice-workspace.spec.js` covers drafts, history and mobile layouts.

## Known Limits

- Full Indic script rendering requires compatible fonts and text shaping.
- NIC portal submission, physical device testing and screen-reader testing
  were outside the release verification. Production checks avoided live issuance.
- The restore drill used synthetic data. The production backup was compared
  directly with live records and files without restoring over production.
- Sessions and rate limits reset on restart. Users need to sign in again.
- The audit previously observed an intermittent test-port failure. It did not
  recur in the final release checks. Preserve assertions if investigating it.

## Agent Operating Notes

- Read source before changing behavior.
- Prefer existing helpers and repo patterns.
- Keep edits scoped.
- Use `rg` for search.
- Use `apply_patch` for manual edits.
- Do not delete runtime data, generated invoices, backups, or private masters.
- If changing production, inspect Nyx live state first and preserve backups.
- For credential checks, report key presence, location, permissions and check
  date only. A rotation requires explicit authorization. Never publish values.
