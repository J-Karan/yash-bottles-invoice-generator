# Invoice Web App

Invoice generation app for Yash Bottles with a React frontend and Express + SQLite backend.

## Data Inputs

- `data/masters/Buyers_Master.csv` - local private buyer master data
- `data/masters/Items_Master.csv` - local private item/rate master data
- `data/templates/Invoice Temp.xlsx`

On first run, local CSV data seeds SQLite automatically. Master CSV files are intentionally ignored
by Git because they can contain private customer and pricing data.

## Backend Refactor (Current Structure)

Server code is now split into focused modules:

- `server/index.js` - server entrypoint
- `server/app.js` - express app and routes
- `server/invoice-core.js` - DB, invoice history, Excel/PDF generation
- `server/invoice-rules.js` - pure invoice math and financial-year rules
- `server/seed-data.js` - first-run operational defaults for special Ship-To and E-way distances
- `server/rate-limit.js` - in-memory rate limiting for password-protected actions
- `server/admin-session.js` - admin token session middleware
- `server/config.js` - runtime paths and config

## Local Run

Use Node.js 22.13.0 or newer. The backend uses the built-in `node:sqlite` module.

Install dependencies:

```powershell
npm install
```

Run frontend + backend:

```powershell
$env:APP_USERNAME="jkaran"
$env:APP_PASSWORD="your-app-login-password"
$env:ADMIN_PASSWORD="your-admin-password"
$env:PAYMENT_PASSWORD="your-payment-password"
npm run dev
```

Open:

```text
http://localhost:5173
```

Run tests:

```powershell
npm test
```

Run the full UI regression suite:

```powershell
npm run test:ui
```

## Production Run

Build frontend:

```powershell
npm run build
```

Start server:

```powershell
$env:APP_USERNAME="jkaran"
$env:APP_PASSWORD="your-app-login-password"
$env:ADMIN_PASSWORD="your-admin-password"
$env:PAYMENT_PASSWORD="your-payment-password"
npm start
```

Open:

```text
http://localhost:5000
```

## Windows LAN Run (.bat)

Use:

```text
start-lan-server.bat
```

Before running the batch file, set both required passwords in the same terminal:

```powershell
set APP_USERNAME=jkaran
set APP_PASSWORD=your-app-login-password
set ADMIN_PASSWORD=your-admin-password
set PAYMENT_PASSWORD=your-payment-password
start-lan-server.bat
```

The launcher builds the frontend and defaults to local access at `http://127.0.0.1:5000`.
For Wi-Fi access, set both `TLS_CERT_FILE` and `TLS_KEY_FILE` to the paths of a
PEM certificate chain and private key outside the repository before launching.
Use a certificate trusted by each device and open the HTTPS hostname or IP
covered by the certificate. With both files set, the launcher defaults to
`HOST=0.0.0.0`. Limit firewall access to trusted devices.

For a TLS reverse proxy on the same machine, use `HOST=127.0.0.1` on the
backend with both TLS variables unset. Check this setting before deploying
to Nyx. App and admin sign-ins are tab-scoped. Existing users must log in
again after upgrading. Each runtime supports one server process.

## Offline backups

Stop the server and any external writers. Run
`node scripts/backup.mjs RUNTIME NEW_BACKUP_DIR` with an existing parent
directory outside the runtime. Restart the server after the command exits.
Only use backups with a `COMPLETE` marker. If publication recovery is pending,
start the server to recover, then stop it and retry with a fresh destination.
Nyx deployment pauses the service during this backup and requests a restart
on failure. Schedule a maintenance window.

To verify a restore, use an empty isolated runtime. Copy `invoice-app.sqlite`
to `data/`, both CSVs to `data/masters/`, and extract `generated.tar.gz` at
the runtime root. Use the matching application and template. The automated
restore drill uses synthetic invoices and checks the database, numbering,
files and retry behavior.

## Generated Files (Updated)

Generated output is now split for clarity:

- Excel: `generated/excel/<financial-year>/<mm-MonthName>/`
- PDF: `generated/pdf/<financial-year>/<mm-MonthName>/`

API download links now return:

- `/downloads/excel/<financial-year>/<mm-MonthName>/<invoice>.xlsx`
- `/downloads/pdf/<financial-year>/<mm-MonthName>/<invoice>.pdf`

Example:

- `/downloads/excel/2026-27/04-April/001-2026-27.xlsx`
- `/downloads/pdf/2026-27/04-April/001-2026-27.pdf`

The frontend now includes an **Invoice History** tab to review previously generated invoices
and open available Excel/PDF files.

History searches the full archive and displays 50 invoices per page.
The workspace requests E-way readiness for those invoices and the most recently
saved invoice while its result is open. API clients can repeat the `key` parameter
on `GET /api/eway/readiness` up to 51 times. The summary covers the matching
invoices. Omitting `key` retains the full archive response for existing clients.

Switching workspace tabs keeps an invoice draft in memory. A confirmation is
required before replacing a changed draft with a historical invoice, resetting
an edit, or logging out. Choose **Keep editing** to cancel. Browser close
warnings depend on browser support. Drafts do not survive reload or session expiry.
The save notification respects the device’s reduced-motion setting.

### PDF character support

PDFs use Helvetica with WinAnsi encoding. Supported accented Latin letters and
punctuation are preserved. The rupee symbol prints as `Rs.`. For unsupported
characters, including Devanagari, generation stops and reports a Unicode code
point such as `U+092A`. No invoice number is consumed. Check the original
spelling before continuing. Do not remove characters from a legal name to
bypass this check. Documents requiring other scripts need additional font support.

Historical regeneration stages both files before replacing either one. If a
legacy layout migration needs to regenerate an unsupported invoice, startup
can stop for review. Keep the original database and files together.

## Software Version and Change Log

The app uses `package.json` as the software update version source. The login screen displays the
current version number, and clicking it opens the in-app change log before login.

Current release:

- `0.3.21` adds invoice review checks, retry protection, consistent GST rounding, scoped E-way readiness, draft warnings and safer PDF generation. Sessions are tab-scoped. See the TLS and offline backup instructions above before upgrading.
- `0.3.20` uses NIC bulk format `1.1.1026`. E-way JSON carries the invoice’s saved non-taxable amount in `OthValue`, alongside the taxable value and GST. [NIC bulk generation tools and field definitions](https://ewaybillgst.gov.in/Staticpages/Bulktools.aspx)
- `0.3.19` exports each E-way item once, preserves saved taxable and invoice values, and checks document age, states, HSN and totals. The default minimum HSN length is four digits. Set `EWAY_MIN_HSN_DIGITS=6` if the preceding financial year aggregate turnover exceeded INR 5 crore.
- `0.3.18` preserves historical invoice snapshots during editing, corrects fully taxable Excel lines, recovers interrupted deletions, and checks database readiness before serving traffic.
- `0.3.17` strengthened login, request validation, and dependency security.

- `0.3.14` - allows deleting only the latest invoice across the newest
  financial year and removes the empty space below the invoice form.
- `0.3.13` - protects saved drafts and admin edits, clears state on logout, adds
  retry for master loading, full-archive history search and pagination, compact
  mobile forms, responsive previews, and keyboard focus improvements.
- `0.3.12` - protects concurrent invoice creation, rolls back failed file publication,
  recovers interrupted saves, cleans obsolete month files, preserves buyer/destination
  snapshots, and isolates deployment tests from production data.
- Legacy billing addresses are frozen from the available buyer master during migration;
  addresses changed before this release cannot be reconstructed automatically.
- `npm test` creates synthetic masters and invoices in a temporary runtime and removes it
  afterward. Direct database tests without the isolated runtime are rejected.

- `0.3.5` - patched Vite/concurrently dev tooling, cleaned npm audits, and made the Node
  test runner deterministic for SQLite-backed tests.
- `0.3.4` - UX polish for history actions, E-way distance entry, preview modal accessibility,
  request hardening, and safer Nyx backup/deploy handling.
- `0.3.3` - historical preview consistency fixes for legacy bags, quantities, and separators.
- `0.3.2` - historical preview now uses saved invoice snapshots instead of recalculating old records.
- `0.3.1` - server repository refactor out of `invoice-core.js`.

When shipping a user-facing update:

- bump `version` in `package.json` and `package-lock.json`
- add a new entry to the frontend change log
- run `npm test`, `npm run build`, and `npm run test:ui`

## Admin Access

- App login endpoint: `POST /api/auth/login`
- `APP_PASSWORD` is required before server startup
- For hosted deployments, set `APP_USERNAME` and `APP_PASSWORD` in the server environment
- Admin password endpoint: `POST /api/admin/login`
- `ADMIN_PASSWORD` is required before server startup
- Payment confirmation uses `PAYMENT_PASSWORD` from environment
- Admin login and payment confirmation attempts are rate-limited in memory

Use `.env.example` as a template.

## Operational Defaults

On first run the server seeds special Ship-To options and buyer distance settings in three SQLite tables.

- `buyer_ship_to_options`
- `eway_buyer_distances`
- `eway_ambiguous_buyer_distances`

Invoice-specific distances are no longer preloaded. Older entries in `eway_invoice_distances` that match the original serial-number defaults cannot establish a route on their own. The app uses an applicable buyer or delivery default or asks for a whole distance from 1 to 4000 km. A new invoice or a changed buyer or delivery address clears the old invoice-specific distance.

E-way export checks the saved details against the [NIC bulk field limits](https://docs.ewaybillgst.gov.in/Documents/bulkewb/EWB_Attributes_new1.xlsx). Correct the flagged details before exporting. HSN codes must contain 4, 6 or 8 digits, with 6 or 8 required when `EWAY_MIN_HSN_DIGITS=6`. The app checks format locally and does not verify classification against the live portal.

## Financial-Year Invoice Numbering

Invoice numbering is financial-year scoped (`NNN/YYYY-YY`) and starts from `001` for each year.

If this app opens an older database where numbering was not reset by financial year, it runs a one-time
normalization that resequences invoices per year and regenerates invoice files with updated keys.

## GitHub Hosting Readiness

This project is now ready to push to GitHub cleanly:

- Runtime artifacts are ignored (`generated/`, SQLite files under `data/`, `dist/`, logs, debug files)
- Environment config template added (`.env.example`)
- Build/start scripts are already in `package.json`

Important: GitHub Pages cannot host this backend (it only serves static sites).  
Use a Node host (for example Render/Railway/Fly/VM) connected to your GitHub repo.
