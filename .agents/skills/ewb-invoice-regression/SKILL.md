---
name: ewb-invoice-regression
description: Use when changing or reviewing this project's invoice calculations, financial-year numbering, saved snapshots, payment flags, Excel/PDF outputs, E-way readiness or NIC JSON, or testing those workflows in Playwright.
---

# EWB invoice regression checks

Read the hard rules in 00_README_FIRST_CONTEXT_FOR_AI_AGENTS.md. Compare the handoff with package.json, README.md, current tests and source because releases can postdate the handoff. Use synthetic fixtures. Keep secrets, real masters, generated customer documents and production databases out of tests and reports.

Trace the affected path from src/App.jsx through server/app.js into the relevant modules. Choose checks based on the change.

- For calculations compare src/invoice-utils.js and server/invoice-rules.js. Exercise a fully taxable line and a line with a non-taxable amount. Check quantity, rounding, tax components and total against independent expectations. Check March 31 and April 1 using business dates for numbering changes.
- For saves trace server/invoice-core.js, invoice-mutations.js, invoice-repository.js and invoice-publication.js under server/. Extend server/invoice-safety.test.js for races and failures. Verify unique gapless creation, latest-only deletion across years, and rollback of the number, rows and both files after a failed publication. Test recovery after interruption when changing the journal.
- For edits issue a synthetic invoice, change master data, then edit only the vehicle. Compare the original key, buyer and destination snapshots, rates, totals and payment status. Check historical preview and both downloads. See tests/ui/invoice-roundtrip.spec.js. Inspect Excel formulas and cached results as well as PDF output when changing generators.
- For E-way changes compare src/hooks/useEwayReadiness.jsx with server/eway-core.js and server/eway-export.test.js. Check date, destination, distance, HSN configuration and inconsistent line totals. Verify each saved line appears once. In format 1.1.1026 compare totalValue, OthValue and totInvValue to saved taxable, non-taxable and final amounts respectively. Verify format changes against the official NIC resources linked from README.md. Local tests alone cannot establish portal acceptance.
- For protected actions check app session expiry, separate admin access, payment confirmation and protected downloads. Use tests/ui/invoice-workspace.spec.js for draft, navigation and mobile behavior.

Run npm test from the root for isolated synthetic masters, SQLite and output files. Avoid direct database tests against the default runtime. For UI work run npm run test:ui through the repository wrapper, which starts Vite on port 5173. For a user-facing release follow README.md version and changelog steps and run npm test, npm run build and npm run test:ui. Report checks actually run, failures and unverified behavior. Deployment is separate.
