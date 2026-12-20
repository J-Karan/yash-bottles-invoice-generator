import { acquireRuntimeLock } from './runtime-lock.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parse } from 'csv-parse/sync'
import {
  buyersPath,
  dataDir,
  dbPath,
  generatedExcelDir,
  generatedPdfDir,
  invoiceServiceFee,
  itemsPath,
  maxLineItems,
} from './config.js'
import { getBusinessDateString } from './date-utils.js'
import {
  normalizeInvoiceDate,
  normalizeInvoiceKey,
  normalizeVehicleNumber,
} from './input-validation.js'
import {
  buildInvoiceLines,
  calculateInvoiceTotals,
  deriveFinancialYearSuffix,
} from './invoice-rules.js'
import {
  defaultBuyerShipToOptions,
  defaultEwayAmbiguousBuyerCodes,
  defaultEwayBuyerDistances,
} from './seed-data.js'
import { repairArchivedExcel } from './repair-excel.js'
import { generateExcelInvoice } from './excel-generator.js'
import {
  buildInvoiceFileTargets,
  deleteGeneratedFile,
  invoiceArtifactPaths,
  deleteInvoiceArtifactsLegacyFullMonth,
  deleteInvoiceArtifactsLegacyNumericMonth,
  fileExists,
} from './invoice-artifacts.js'
import { generatePdfInvoice } from './pdf-generator.js'
import { initEwayRepository, unsupportedBillingState } from './eway-core.js'
import { invoiceReview } from '../src/invoice-money.js'
import { createHash } from 'node:crypto'
import { withInvoiceMutation } from './invoice-mutations.js'
import { prepareDeletion, preparePublication, publishFiles, finishPublication, recoverPublications } from './invoice-publication.js'
import {
  initRepository,
  withTransaction,
  parseInvoiceNumber,
  resolveShipToSelection,
  readBuyers,
  readItems,
  readInvoiceHistory,
  readInvoiceDraft,
  readInvoiceSnapshot,
  requireInvoiceRevision,
  deleteInvoiceHistory as deleteInvoiceHistoryFromRepository,
  readPaymentSummary,
  markUnpaidInvoicesPaid as markUnpaidInvoicesPaidInRepository,
  createBuyer,
  updateBuyer,
  deleteBuyer,
  createItem,
  updateItem,
  deleteItem,
} from './invoice-repository.js'

let db
const dbReady = initializeDatabase()
const baselinePaidAt = '2026-03-28T00:00:00+05:30'

export function checkDatabaseHealth() {
  db.prepare('SELECT invoice_number FROM invoices LIMIT 1').get()
}

async function readCsv(filePath) {
  const content = await fs.readFile(filePath, 'utf8')
  return parse(content, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
  })
}

async function initializeDatabase() {
  await fs.mkdir(dataDir, { recursive: true })
  acquireRuntimeLock(dataDir)
  await fs.mkdir(generatedExcelDir, { recursive: true })
  await fs.mkdir(generatedPdfDir, { recursive: true })

  db = new DatabaseSync(dbPath)
  initRepository(db)
  initEwayRepository(db)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS buyers (
      buyer_code TEXT PRIMARY KEY,
      buyer_name TEXT NOT NULL,
      address_line1 TEXT DEFAULT '',
      address_line2 TEXT DEFAULT '',
      address_line3 TEXT DEFAULT '',
      city_state_pin TEXT DEFAULT '',
      gstin TEXT DEFAULT '',
      ship_to_name TEXT DEFAULT '',
      ship_to_address TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS items (
      item_code TEXT PRIMARY KEY,
      description TEXT NOT NULL,
      hsn_code TEXT DEFAULT '',
      gross_rate REAL NOT NULL DEFAULT 0,
      non_taxable_rate REAL NOT NULL DEFAULT 0,
      bottles_per_bag INTEGER NOT NULL DEFAULT 0,
      dad_writes_as TEXT DEFAULT '',
      category TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS invoice_sequences (
      financial_year TEXT PRIMARY KEY,
      next_serial INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invoices (
      invoice_number TEXT PRIMARY KEY,
      invoice_key TEXT NOT NULL UNIQUE,
      invoice_date TEXT NOT NULL,
      vehicle_number TEXT NOT NULL,
      quantity REAL NOT NULL,
      amount REAL NOT NULL,
      non_taxable_value REAL NOT NULL,
      taxable_value REAL NOT NULL,
      cgst REAL NOT NULL,
      sgst REAL NOT NULL,
      taxable_after_gst REAL NOT NULL,
      total REAL NOT NULL,
      buyer_code TEXT NOT NULL,
      buyer_name_snapshot TEXT NOT NULL,
      buyer_gstin_snapshot TEXT DEFAULT '',
      ship_to_name_snapshot TEXT DEFAULT '',
      ship_to_address_snapshot TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS invoice_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number TEXT NOT NULL,
      line_index INTEGER NOT NULL,
      item_code TEXT NOT NULL,
      item_description_snapshot TEXT NOT NULL,
      hsn_code_snapshot TEXT DEFAULT '',
      bags REAL NOT NULL,
      bottles_per_bag REAL NOT NULL,
      quantity REAL NOT NULL,
      gross_rate REAL NOT NULL,
      amount REAL NOT NULL,
      non_taxable_rate REAL NOT NULL,
      non_taxable_value REAL NOT NULL,
      taxable_rate REAL NOT NULL,
      taxable_value REAL NOT NULL,
      FOREIGN KEY (invoice_number) REFERENCES invoices(invoice_number) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS invoice_lines_by_invoice ON invoice_lines(invoice_number, line_index);

    CREATE TABLE IF NOT EXISTS app_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS buyer_ship_to_options (
      buyer_code TEXT NOT NULL,
      option_id TEXT NOT NULL,
      label TEXT NOT NULL,
      ship_to_name TEXT NOT NULL,
      ship_to_address TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (buyer_code, option_id),
      FOREIGN KEY (buyer_code) REFERENCES buyers(buyer_code) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS eway_invoice_distances (
      invoice_key TEXT PRIMARY KEY,
      distance_km INTEGER NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS eway_buyer_distances (
      buyer_code TEXT PRIMARY KEY,
      distance_km INTEGER NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS eway_ambiguous_buyer_distances (
      buyer_code TEXT PRIMARY KEY,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    DELETE FROM invoice_lines WHERE invoice_number NOT IN (SELECT invoice_number FROM invoices);
    DELETE FROM buyer_ship_to_options WHERE buyer_code NOT IN (SELECT buyer_code FROM buyers);
    UPDATE invoices SET created_at = replace(created_at, ' ', 'T') || '.000Z' WHERE instr(created_at, 'T') = 0;
  `)

  recoverPublications(db)
  migrateInvoicePaymentTracking()
  await seedDatabaseFromCsv()
  migrateBuyerSnapshots()
  seedOperationalDefaults()
  await normalizeInvoiceNumberingByFinancialYear()
  await normalizeGeneratedFileLayout()
  await normalizeGeneratedFileLayoutFullMonth()
  await normalizeGeneratedFileLayoutNumberedMonth()
  const repaired = await repairArchivedExcel(db)
  if (repaired) console.log(`Repaired invoice formulas in ${repaired} archived workbook(s).`)
}

function migrateBuyerSnapshots() {
  for (const column of ['address_line1', 'address_line2', 'address_line3', 'city_state_pin']) {
    addInvoiceColumnIfMissing(`buyer_${column}_snapshot`, 'TEXT DEFAULT NULL')
    // Legacy invoices never stored billing addresses. Freeze the available master
    // once; do not claim it reconstructs an address that was changed in the past.
    db.exec(`UPDATE invoices SET buyer_${column}_snapshot = COALESCE(
      (SELECT ${column} FROM buyers WHERE buyers.buyer_code = invoices.buyer_code), '')
      WHERE buyer_${column}_snapshot IS NULL`)
  }
}

function migrateInvoicePaymentTracking() {
  addInvoiceColumnIfMissing('is_paid', 'INTEGER NOT NULL DEFAULT 0')
  addInvoiceColumnIfMissing('paid_at', "TEXT DEFAULT ''")
  addInvoiceColumnIfMissing('paid_amount', 'REAL NOT NULL DEFAULT 0')
  addInvoiceColumnIfMissing('payment_batch_note', "TEXT DEFAULT ''")
  addInvoiceColumnIfMissing('ship_to_name_snapshot', "TEXT DEFAULT ''")
  addInvoiceColumnIfMissing('ship_to_address_snapshot', "TEXT DEFAULT ''")
  seedPaymentTrackingBaseline()
  normalizeBaselinePaymentDate()
}

function addInvoiceColumnIfMissing(columnName, columnDefinition) {
  const columns = db.prepare('PRAGMA table_info(invoices)').all()
  const exists = columns.some((column) => column.name === columnName)
  if (!exists) {
    db.exec(`ALTER TABLE invoices ADD COLUMN ${columnName} ${columnDefinition}`)
  }
}

function seedPaymentTrackingBaseline() {
  const seedKey = 'payment_tracking_seed_v1'
  const existing = db.prepare('SELECT setting_value FROM app_settings WHERE setting_key = ?').get(seedKey)
  if (existing) {
    return
  }

  const invoices = db.prepare(`
    SELECT invoice_number
    FROM invoices
    ORDER BY created_at DESC, invoice_number DESC
  `).all()

  const unpaidNumbers = new Set(invoices.slice(0, 5).map((invoice) => invoice.invoice_number))
  const markInvoice = db.prepare(`
    UPDATE invoices
    SET
      is_paid = ?,
      paid_at = ?,
      paid_amount = ?,
      payment_batch_note = ?
    WHERE invoice_number = ?
  `)

  const seedBaseline = withTransaction(() => {
    invoices.forEach((invoice) => {
      const isUnpaid = unpaidNumbers.has(invoice.invoice_number)
      markInvoice.run(
        isUnpaid ? 0 : 1,
        isUnpaid ? '' : baselinePaidAt,
        isUnpaid ? 0 : invoiceServiceFee,
        isUnpaid ? 'Generated after payment counter reset.' : 'Paid before payment counter reset.',
        invoice.invoice_number,
      )
    })

    db.prepare(`
      INSERT INTO app_settings (setting_key, setting_value, updated_at)
      VALUES (?, ?, CURRENT_TIMESTAMP)
    `).run(seedKey, 'latest_5_unpaid')
  })

  seedBaseline()
}

function normalizeBaselinePaymentDate() {
  const migrationKey = 'payment_tracking_baseline_date_v1'
  const applyMigration = withTransaction(() => {
    const existing = db.prepare('SELECT setting_value FROM app_settings WHERE setting_key = ?').get(migrationKey)
    if (existing) {
      return
    }

    db.prepare(`
      UPDATE invoices
      SET paid_at = ?
      WHERE
        is_paid = 1
        AND payment_batch_note = 'Paid before payment counter reset.'
        AND paid_at != ?
    `).run(baselinePaidAt, baselinePaidAt)

    db.prepare(`
      INSERT INTO app_settings (setting_key, setting_value, updated_at)
      VALUES (?, ?, CURRENT_TIMESTAMP)
    `).run(migrationKey, baselinePaidAt)
  })

  applyMigration()
}

async function seedDatabaseFromCsv() {
  const buyerCount = db.prepare('SELECT COUNT(*) AS count FROM buyers').get().count
  if (!buyerCount) {
    const buyers = await readCsv(buyersPath)
    const insertBuyer = db.prepare(`
      INSERT INTO buyers (
        buyer_code,
        buyer_name,
        address_line1,
        address_line2,
        address_line3,
        city_state_pin,
        gstin,
        ship_to_name,
        ship_to_address
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)

    const insertManyBuyers = withTransaction((rows) => {
      rows.forEach((buyer) => {
        insertBuyer.run(
          buyer.Buyer_Code,
          buyer.Buyer_Name,
          buyer.Address_Line1 || '',
          buyer.Address_Line2 || '',
          buyer.Address_Line3 || '',
          buyer.City_State_Pin || '',
          buyer.GSTIN || '',
          buyer.Ship_To_Name || '',
          buyer.Ship_To_Address || '',
        )
      })
    })

    insertManyBuyers(buyers)
  }

  const itemCount = db.prepare('SELECT COUNT(*) AS count FROM items').get().count
  if (!itemCount) {
    const items = await readCsv(itemsPath)
    const insertItem = db.prepare(`
      INSERT INTO items (
        item_code,
        description,
        hsn_code,
        gross_rate,
        non_taxable_rate,
        bottles_per_bag,
        dad_writes_as,
        category
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)

    const insertManyItems = withTransaction((rows) => {
      rows.forEach((item) => {
        insertItem.run(
          item.Item_Code,
          item.Description,
          item.HSN_Code || '',
          Number(item.Gross_Rate || 0),
          Number(item.Non_Taxable_Rate || 0),
          Number(item.Bottles_Per_Bag || 0),
          item.Dad_Writes_As || '',
          item.Category || '',
        )
      })
    })

    insertManyItems(items)
  }
}

function seedOperationalDefaults() {
  const seedKey = 'operational_defaults_seed_v1'
  if (db.prepare('SELECT 1 FROM app_settings WHERE setting_key = ?').get(seedKey)) return

  const insertShipTo = db.prepare(`
    INSERT OR IGNORE INTO buyer_ship_to_options (
      buyer_code,
      option_id,
      label,
      ship_to_name,
      ship_to_address
  ) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM buyers WHERE buyer_code = ?)
  `)

  const seedDefaults = withTransaction(() => {
    for (const option of defaultBuyerShipToOptions) {
      insertShipTo.run(option.buyerCode, option.optionId, option.label,
        option.shipToName, option.shipToAddress, option.buyerCode)
    }
    const insertBuyerDistance = db.prepare(`
      INSERT OR IGNORE INTO eway_buyer_distances (buyer_code, distance_km)
      VALUES (?, ?)
    `)
    defaultEwayBuyerDistances.forEach(([buyerCode, distanceKm]) => {
      insertBuyerDistance.run(buyerCode, distanceKm)
    })

    const insertAmbiguousBuyer = db.prepare(`
      INSERT OR IGNORE INTO eway_ambiguous_buyer_distances (buyer_code)
      VALUES (?)
    `)
    defaultEwayAmbiguousBuyerCodes.forEach((buyerCode) => {
      insertAmbiguousBuyer.run(buyerCode)
    })
    db.prepare('INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?)').run(seedKey, 'seeded')
  })
  seedDefaults()
}

async function normalizeInvoiceNumberingByFinancialYear() {
  const migrationKey = 'invoice_financial_year_resequence_v1'
  const existing = db.prepare('SELECT setting_value FROM app_settings WHERE setting_key = ?').get(migrationKey)
  if (existing) {
    return
  }

  const invoiceRows = db.prepare(`
    SELECT invoice_number, invoice_key, invoice_date, created_at
    FROM invoices
    ORDER BY invoice_date ASC, created_at ASC, invoice_number ASC
  `).all()

  const serialByFinancialYear = new Map()
  const renamePlan = []

  invoiceRows.forEach((row, index) => {
    const financialYear = resolveInvoiceFinancialYear(row)
    const nextSerial = (serialByFinancialYear.get(financialYear) || 0) + 1
    serialByFinancialYear.set(financialYear, nextSerial)

    const newInvoiceNumber = `${String(nextSerial).padStart(3, '0')}/${financialYear}`
    const newInvoiceKey = newInvoiceNumber.replace('/', '-')
    if (newInvoiceNumber === row.invoice_number && newInvoiceKey === row.invoice_key) {
      return
    }

    renamePlan.push({
      oldInvoiceNumber: row.invoice_number,
      oldInvoiceKey: row.invoice_key,
      oldInvoiceDate: row.invoice_date,
      newInvoiceNumber,
      newInvoiceKey,
      tempInvoiceNumber: `TMP-${index + 1}-${Date.now()}`,
      tempInvoiceKey: `tmp-${index + 1}-${Date.now()}`,
    })
  })

  const journals = []
  const applyMigration = withTransaction((changes) => {
    changes.forEach((change) => {
      db.prepare('UPDATE invoice_lines SET invoice_number = ? WHERE invoice_number = ?')
        .run(change.tempInvoiceNumber, change.oldInvoiceNumber)
      db.prepare('UPDATE invoices SET invoice_number = ?, invoice_key = ? WHERE invoice_number = ?')
        .run(change.tempInvoiceNumber, change.tempInvoiceKey, change.oldInvoiceNumber)
      db.prepare('UPDATE eway_invoice_distances SET invoice_key = ?, updated_at = CURRENT_TIMESTAMP WHERE invoice_key = ?')
        .run(change.tempInvoiceKey, change.oldInvoiceKey)
    })

    changes.forEach((change) => {
      db.prepare('UPDATE invoice_lines SET invoice_number = ? WHERE invoice_number = ?')
        .run(change.newInvoiceNumber, change.tempInvoiceNumber)
      db.prepare('UPDATE invoices SET invoice_number = ?, invoice_key = ? WHERE invoice_number = ?')
        .run(change.newInvoiceNumber, change.newInvoiceKey, change.tempInvoiceNumber)
      db.prepare('DELETE FROM eway_invoice_distances WHERE invoice_key = ?').run(change.newInvoiceKey)
      db.prepare('UPDATE eway_invoice_distances SET invoice_key = ?, updated_at = CURRENT_TIMESTAMP WHERE invoice_key = ?')
        .run(change.newInvoiceKey, change.tempInvoiceKey)
    })

    rebuildInvoiceSequences()
    for (const journal of journals) publishFiles(journal, db)
    db.prepare('INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?)')
      .run(migrationKey, String(changes.length))
  })

  // Generate from original snapshots before renaming anything. A swap can reuse
  // another invoice's old path, so only retire paths outside the final set.
  try {
    const destinations = new Set()
    const oldPaths = []
    for (const change of renamePlan) {
      const invoice = buildInvoiceArtifactPayload(change.oldInvoiceNumber)
      invoice.invoiceNumber = change.newInvoiceNumber
      invoice.invoiceKey = change.newInvoiceKey
      const targets = buildInvoiceFileTargets(invoice.invoiceDate, invoice.invoiceKey)
      for (const target of Object.values(targets)) destinations.add(target.absolutePath)
      oldPaths.push(...invoiceArtifactPaths(change.oldInvoiceDate, change.oldInvoiceKey))
      journals.push(await stageInvoiceFiles(invoice, targets))
    }
    const obsolete = oldPaths.filter(file => !destinations.has(file))
    if (obsolete.length) journals.push(prepareDeletion(obsolete))
    db.exec('PRAGMA foreign_keys = OFF')
    applyMigration(renamePlan)
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
    for (const journal of journals) finishPublication(journal, db)
  }
}

async function normalizeGeneratedFileLayout() {
  const migrationKey = 'invoice_generated_file_layout_v1'
  const existing = db.prepare('SELECT setting_value FROM app_settings WHERE setting_key = ?').get(migrationKey)
  if (existing) {
    return
  }

  const invoices = db.prepare(`
    SELECT invoice_number, invoice_key, invoice_date
    FROM invoices
    ORDER BY invoice_date ASC, created_at ASC, invoice_number ASC
  `).all()

  let regeneratedCount = 0

  for (const invoice of invoices) {
    const targets = buildInvoiceFileTargets(invoice.invoice_date, invoice.invoice_key)
    const [excelExists, pdfExists] = await Promise.all([
      fileExists(targets.excel.absolutePath),
      fileExists(targets.pdf.absolutePath),
    ])

    if (!excelExists || !pdfExists) {
      await regenerateInvoiceArtifacts(invoice.invoice_number, invoice.invoice_key)
      regeneratedCount += 1
    }

    await Promise.all([
      deleteGeneratedFile(generatedExcelDir, `${invoice.invoice_key}.xlsx`),
      deleteGeneratedFile(generatedPdfDir, `${invoice.invoice_key}.pdf`),
    ])
  }

  db.prepare(`
    INSERT INTO app_settings (setting_key, setting_value, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
  `).run(migrationKey, String(regeneratedCount))
}

async function normalizeGeneratedFileLayoutFullMonth() {
  const migrationKey = 'invoice_generated_file_layout_v3_full_month_cleanup'
  const existing = db.prepare('SELECT setting_value FROM app_settings WHERE setting_key = ?').get(migrationKey)
  if (existing) {
    return
  }

  const invoices = db.prepare(`
    SELECT invoice_number, invoice_key, invoice_date
    FROM invoices
    ORDER BY invoice_date ASC, created_at ASC, invoice_number ASC
  `).all()

  let regeneratedCount = 0
  for (const invoice of invoices) {
    const targets = buildInvoiceFileTargets(invoice.invoice_date, invoice.invoice_key)
    const [excelExists, pdfExists] = await Promise.all([
      fileExists(targets.excel.absolutePath),
      fileExists(targets.pdf.absolutePath),
    ])

    if (!excelExists || !pdfExists) {
      await regenerateInvoiceArtifacts(invoice.invoice_number, invoice.invoice_key)
      regeneratedCount += 1
    }

    await deleteInvoiceArtifactsLegacyNumericMonth(invoice.invoice_date, invoice.invoice_key)
  }

  await Promise.all([
    removeLegacyNumericMonthDirectories(generatedExcelDir),
    removeLegacyNumericMonthDirectories(generatedPdfDir),
  ])

  db.prepare(`
    INSERT INTO app_settings (setting_key, setting_value, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
  `).run(migrationKey, String(regeneratedCount))
}

async function normalizeGeneratedFileLayoutNumberedMonth() {
  const migrationKey = 'invoice_generated_file_layout_v4_numbered_month'
  const existing = db.prepare('SELECT setting_value FROM app_settings WHERE setting_key = ?').get(migrationKey)
  if (existing) {
    return
  }

  const invoices = db.prepare(`
    SELECT invoice_number, invoice_key, invoice_date
    FROM invoices
    ORDER BY invoice_date ASC, created_at ASC, invoice_number ASC
  `).all()

  let regeneratedCount = 0
  for (const invoice of invoices) {
    const targets = buildInvoiceFileTargets(invoice.invoice_date, invoice.invoice_key)
    const [excelExists, pdfExists] = await Promise.all([
      fileExists(targets.excel.absolutePath),
      fileExists(targets.pdf.absolutePath),
    ])

    if (!excelExists || !pdfExists) {
      await regenerateInvoiceArtifacts(invoice.invoice_number, invoice.invoice_key)
      regeneratedCount += 1
    }

    await deleteInvoiceArtifactsLegacyFullMonth(invoice.invoice_date, invoice.invoice_key)
  }

  await Promise.all([
    removeLegacyFullMonthDirectories(generatedExcelDir),
    removeLegacyFullMonthDirectories(generatedPdfDir),
  ])

  db.prepare(`
    INSERT INTO app_settings (setting_key, setting_value, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
  `).run(migrationKey, String(regeneratedCount))
}

async function removeLegacyNumericMonthDirectories(baseDir) {
  const years = await fs.readdir(baseDir, { withFileTypes: true })
  for (const yearEntry of years) {
    if (!yearEntry.isDirectory()) {
      continue
    }

    const yearPath = path.join(baseDir, yearEntry.name)
    const months = await fs.readdir(yearPath, { withFileTypes: true })
    for (const monthEntry of months) {
      if (!monthEntry.isDirectory()) {
        continue
      }
      if (!/^\d{4}-\d{2}$/.test(monthEntry.name)) {
        continue
      }

      await fs.rm(path.join(yearPath, monthEntry.name), { recursive: true, force: true })
    }
  }
}

async function removeLegacyFullMonthDirectories(baseDir) {
  const years = await fs.readdir(baseDir, { withFileTypes: true })
  for (const yearEntry of years) {
    if (!yearEntry.isDirectory()) {
      continue
    }

    const yearPath = path.join(baseDir, yearEntry.name)
    const months = await fs.readdir(yearPath, { withFileTypes: true })
    for (const monthEntry of months) {
      if (!monthEntry.isDirectory()) {
        continue
      }
      if (!/^[A-Za-z]+$/.test(monthEntry.name)) {
        continue
      }

      await fs.rm(path.join(yearPath, monthEntry.name), { recursive: true, force: true })
    }
  }
}

function resolveInvoiceFinancialYear(row) {
  const invoiceDate = String(row.invoice_date || '').trim()
  if (invoiceDate) {
    try {
      return deriveFinancialYearSuffix(invoiceDate)
    } catch {
      // Fall through to invoice number parsing for legacy rows.
    }
  }

  const parsed = parseInvoiceNumber(row.invoice_number)
  if (parsed?.financialYear) {
    return parsed.financialYear
  }

  throw new Error(`Unable to determine financial year for invoice ${row.invoice_number}.`)
}

function rebuildInvoiceSequences() {
  const sequenceByYear = new Map()
  const invoices = db.prepare('SELECT invoice_number FROM invoices').all()

  invoices.forEach((invoice) => {
    const parsed = parseInvoiceNumber(invoice.invoice_number)
    if (!parsed) {
      return
    }
    const current = sequenceByYear.get(parsed.financialYear) || 0
    sequenceByYear.set(parsed.financialYear, Math.max(current, parsed.serial))
  })

  db.prepare('DELETE FROM invoice_sequences').run()
  const insertSequence = db.prepare(`
    INSERT INTO invoice_sequences (financial_year, next_serial)
    VALUES (?, ?)
  `)
  for (const [financialYear, maxSerial] of [...sequenceByYear.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    insertSequence.run(financialYear, maxSerial + 1)
  }
}

function buildInvoiceArtifactPayload(invoiceNumber) {
  const invoice = db.prepare(`
    SELECT
      i.invoice_number,
      i.invoice_key,
      i.invoice_date,
      i.vehicle_number,
      i.quantity,
      i.amount,
      i.non_taxable_value,
      i.taxable_value,
      i.cgst,
      i.sgst,
      i.taxable_after_gst,
      i.total,
      i.buyer_code,
      i.buyer_name_snapshot,
      i.buyer_gstin_snapshot,
      i.ship_to_name_snapshot,
      i.ship_to_address_snapshot,
      i.buyer_address_line1_snapshot AS address_line1,
      i.buyer_address_line2_snapshot AS address_line2,
      i.buyer_address_line3_snapshot AS address_line3,
      i.buyer_city_state_pin_snapshot AS city_state_pin
    FROM invoices i
    LEFT JOIN buyers b ON b.buyer_code = i.buyer_code
    WHERE i.invoice_number = ?
  `).get(invoiceNumber)

  if (!invoice) {
    throw new Error(`Invoice was not found for artifact regeneration: ${invoiceNumber}`)
  }

  const lines = db.prepare(`
    SELECT
      item_code,
      item_description_snapshot,
      hsn_code_snapshot,
      bags,
      bottles_per_bag,
      quantity,
      gross_rate,
      amount,
      non_taxable_rate,
      non_taxable_value,
      taxable_rate,
      taxable_value
    FROM invoice_lines
    WHERE invoice_number = ?
    ORDER BY line_index ASC, id ASC
  `).all(invoiceNumber)

  return {
    invoiceNumber: invoice.invoice_number,
    invoiceKey: invoice.invoice_key,
    invoiceDate: invoice.invoice_date,
    vehicleNumber: invoice.vehicle_number,
    quantity: Number(invoice.quantity || 0),
    amount: Number(invoice.amount || 0),
    nonTaxableValue: Number(invoice.non_taxable_value || 0),
    taxableValue: Number(invoice.taxable_value || 0),
    cgst: Number(invoice.cgst || 0),
    sgst: Number(invoice.sgst || 0),
    taxableAfterGst: Number(invoice.taxable_after_gst || 0),
    total: Number(invoice.total || 0),
    buyer: {
      Buyer_Code: invoice.buyer_code,
      Buyer_Name: invoice.buyer_name_snapshot,
      Address_Line1: invoice.address_line1 || '',
      Address_Line2: invoice.address_line2 || '',
      Address_Line3: invoice.address_line3 || '',
      City_State_Pin: invoice.city_state_pin || '',
      GSTIN: invoice.buyer_gstin_snapshot || '',
      Ship_To_Name: invoice.ship_to_name_snapshot || '',
      Ship_To_Address: invoice.ship_to_address_snapshot || '',
    },
    lines: lines.map((line) => ({
      item: {
        Item_Code: line.item_code,
        Description: line.item_description_snapshot,
        HSN_Code: line.hsn_code_snapshot || '',
      },
      bags: Number(line.bags || 0),
      bottlesPerBag: Number(line.bottles_per_bag || 0),
      quantity: Number(line.quantity || 0),
      grossRate: Number(line.gross_rate || 0),
      amount: Number(line.amount || 0),
      nonTaxableRate: Number(line.non_taxable_rate || 0),
      nonTaxableValue: Number(line.non_taxable_value || 0),
      taxableRate: Number(line.taxable_rate || 0),
      taxableValue: Number(line.taxable_value || 0),
    })),
  }
}

async function regenerateInvoiceArtifacts(invoiceNumber, invoiceKey) {
  const invoice = buildInvoiceArtifactPayload(invoiceNumber)
  const targets = buildInvoiceFileTargets(invoice.invoiceDate, invoiceKey)

  const publication = await stageInvoiceFiles(invoice, targets)
  try {
    withTransaction(() => publishFiles(publication, db))()
  } finally {
    finishPublication(publication, db)
  }
}

// Database operations are imported from './invoice-repository.js'


async function buildInvoicePayload(input) {
  await dbReady
  const buyers = await readBuyers()
  const items = await readItems()

  const buyer = buyers.find((entry) => entry.Buyer_Code === input.buyerCode)
  if (!buyer) {
    throw new Error('Selected buyer was not found.')
  }

  const lineItemsInput = Array.isArray(input.lineItems) ? input.lineItems : []
  if (!lineItemsInput.length) {
    throw new Error('At least one invoice item is required.')
  }
  if (lineItemsInput.length > maxLineItems) {
    throw new Error(`This template supports up to ${maxLineItems} item rows per invoice.`)
  }

  const vehicleNumber = normalizeVehicleNumber(input.vehicleNumber)
  const invoiceDate = normalizeInvoiceDate(input.invoiceDate || getBusinessDateString())
  const draft = input.editInvoiceKey ? await readInvoiceDraft(normalizeInvoiceKey(input.editInvoiceKey)) : null
  if (draft) requireInvoiceRevision(draft.editRevision, input.editRevision)
  const invoiceNumber = draft?.invoiceNumber || await previewNextInvoiceNumber(invoiceDate)
  const invoiceKey = invoiceNumber.replace('/', '-')
  if (draft) assertEditedInvoiceDateMatchesInvoiceNumber(invoiceNumber, invoiceDate)

  const sameBuyer = draft?.buyerCode === input.buyerCode
  const keepDestination = sameBuyer && (!input.shipToOptionId || input.shipToOptionId === draft.shipToOptionId)
  const shipToSelection = keepDestination ? {
    id: draft.shipToOptionId,
    shipToName: draft.buyerSnapshot.Ship_To_Name,
    shipToAddress: draft.buyerSnapshot.Ship_To_Address,
  } : resolveShipToSelection(buyer, input.shipToOptionId)

  const used = new Set()
  let unchanged = draft && draft.savedLines.length === lineItemsInput.length
  const lines = lineItemsInput.map((line, index) => {
    // Older clients supplied only item code and bags. New clients identify original
    // rows explicitly so removing or adding a duplicate item preserves its own price.
    const sourceIndex = line.savedLineIndex === undefined ? index : line.savedLineIndex
    const saved = Number.isInteger(sourceIndex) ? draft?.savedLines[sourceIndex] : null
    if (saved && line.itemCode === saved.itemCode) {
      if (used.has(sourceIndex)) throw new Error('A saved invoice line was selected twice.')
      used.add(sourceIndex)
      if (String(line.bags ?? '').trim() !== '' && Number(line.bags) === saved.bags) {
        return {
          item: { ...saved.selectedItem, Description: saved.storedDescription },
          bags: saved.storedBags, bottlesPerBag: saved.storedPackSize, quantity: saved.quantity,
          grossRate: saved.grossRate, amount: saved.amount, nonTaxableRate: saved.nonTaxableRate,
          nonTaxableValue: saved.nonTaxableValue, taxableRate: saved.taxableRate, taxableValue: saved.taxableValue,
        }
      }
      if (!saved.bottlesPerBag) throw new Error('Historical pack size is unknown. Replace the line to use the current item.')
      unchanged = false
      return buildInvoiceLines([line], [saved.selectedItem], index)[0]
    }
    unchanged = false
    return buildInvoiceLines([line], items, index)[0]
  })
  const totals = unchanged ? draft.savedTotals : calculateInvoiceTotals(lines)
  const billing = sameBuyer ? draft.buyerSnapshot : buyer
  if ((!sameBuyer || !unchanged) && unsupportedBillingState(billing.GSTIN)) {
    throw new Error('This billing state requires IGST review. Only local CGST and SGST invoices are supported.')
  }
  if (input.review !== undefined && input.review !== invoiceReview(billing, shipToSelection, lines, totals)) {
    const error = new Error('Invoice details changed. Review the refreshed items, HSN codes, prices, address and totals before saving again.')
    error.statusCode = 409
    error.details = { refreshMasters: true }
    throw error
  }

  return {
    invoiceNumber,
    invoiceKey,
    editInvoiceKey: input.editInvoiceKey || '',
    editRevision: draft?.editRevision,
    invoiceDate,
    vehicleNumber,
    ...totals,
    buyer: {
      ...buyer,
      ...(sameBuyer ? draft.buyerSnapshot : {}),
      Ship_To_Name: shipToSelection.shipToName,
      Ship_To_Address: shipToSelection.shipToAddress,
    },
    shipToOptionId: shipToSelection.id,
    lines,
  }
}

async function previewNextInvoiceNumber(invoiceDate) {
  await dbReady
  const suffix = deriveFinancialYearSuffix(invoiceDate)
  const existing = db.prepare('SELECT next_serial FROM invoice_sequences WHERE financial_year = ?').get(suffix)
  const nextSerial = existing?.next_serial ?? 1

  return `${String(nextSerial).padStart(3, '0')}/${suffix}`
}

function reserveInvoiceNumberForNewPayload(payload, existingInvoice) {
  if (payload.editInvoiceKey) {
    if (!existingInvoice || existingInvoice.invoice_key !== payload.editInvoiceKey) {
      throw new Error('Invoice to update was not found.')
    }
    return
  }
  if (existingInvoice) throw new Error('Invoice number is no longer available. Generate again.')

  const parsed = parseInvoiceNumber(payload.invoiceNumber)
  if (!parsed?.financialYear) {
    throw new Error(`Unable to determine financial year for invoice ${payload.invoiceNumber}.`)
  }

  const dateFinancialYear = deriveFinancialYearSuffix(payload.invoiceDate)
  if (dateFinancialYear !== parsed.financialYear) {
    throw new Error(`Invoice ${payload.invoiceNumber} does not match invoice date financial year ${dateFinancialYear}.`)
  }

  const existingSequence = db.prepare('SELECT next_serial FROM invoice_sequences WHERE financial_year = ?').get(parsed.financialYear)
  const nextSerial = existingSequence?.next_serial ?? 1
  if (parsed.serial !== nextSerial) {
    throw new Error(
      `Invoice number ${payload.invoiceNumber} is no longer available. ` +
        `Refresh and generate again to use ${String(nextSerial).padStart(3, '0')}/${parsed.financialYear}.`,
    )
  }

  if (existingSequence) {
    db.prepare('UPDATE invoice_sequences SET next_serial = ? WHERE financial_year = ?').run(nextSerial + 1, parsed.financialYear)
  } else {
    db.prepare('INSERT INTO invoice_sequences (financial_year, next_serial) VALUES (?, ?)').run(parsed.financialYear, 2)
  }
}

function assertEditedInvoiceDateMatchesInvoiceNumber(invoiceNumber, invoiceDate) {
  const parsed = parseInvoiceNumber(invoiceNumber)
  if (!parsed?.financialYear) {
    throw new Error(`Unable to determine financial year for invoice ${invoiceNumber}.`)
  }

  const dateFinancialYear = deriveFinancialYearSuffix(invoiceDate)
  if (dateFinancialYear !== parsed.financialYear) {
    throw new Error(
      `Invoice ${invoiceNumber} belongs to financial year ${parsed.financialYear}. ` +
        `Choose a date within ${parsed.financialYear}, or create a new invoice for ${dateFinancialYear}.`,
    )
  }
}

function normalizeTimestampToIso(val) {
  if (!val) return new Date().toISOString()
  if (val.includes('T')) return val
  return val.replace(' ', 'T') + '.000Z'
}

async function saveInvoiceHistory(invoice, beforeCommit) {
  await dbReady

  const persistInvoice = withTransaction((payload) => {
    const existingInvoice = db.prepare(`
      SELECT invoice_key, is_paid, paid_at, paid_amount, payment_batch_note, created_at,
             buyer_code, ship_to_name_snapshot, ship_to_address_snapshot
      FROM invoices
      WHERE invoice_number = ?
    `).get(payload.invoiceNumber)
    reserveInvoiceNumberForNewPayload(payload, existingInvoice)
    if (payload.editInvoiceKey) {
      requireInvoiceRevision(readInvoiceSnapshot(payload.invoiceKey).editRevision, payload.editRevision)
    }
    if (!existingInvoice || existingInvoice.buyer_code !== payload.buyer.Buyer_Code ||
        existingInvoice.ship_to_name_snapshot !== payload.buyer.Ship_To_Name ||
        existingInvoice.ship_to_address_snapshot !== payload.buyer.Ship_To_Address) {
      db.prepare('DELETE FROM eway_invoice_distances WHERE invoice_key = ?').run(payload.invoiceKey)
    }

    db.prepare(`
      INSERT INTO invoices (
        invoice_number,
        invoice_key,
        invoice_date,
        vehicle_number,
        quantity,
        amount,
        non_taxable_value,
        taxable_value,
        cgst,
        sgst,
        taxable_after_gst,
        total,
        buyer_code,
        buyer_name_snapshot,
        buyer_gstin_snapshot,
        ship_to_name_snapshot,
        ship_to_address_snapshot,
        is_paid,
        paid_at,
        paid_amount,
        payment_batch_note,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(invoice_number) DO UPDATE SET
        invoice_key = excluded.invoice_key,
        invoice_date = excluded.invoice_date,
        vehicle_number = excluded.vehicle_number,
        quantity = excluded.quantity,
        amount = excluded.amount,
        non_taxable_value = excluded.non_taxable_value,
        taxable_value = excluded.taxable_value,
        cgst = excluded.cgst,
        sgst = excluded.sgst,
        taxable_after_gst = excluded.taxable_after_gst,
        total = excluded.total,
        buyer_code = excluded.buyer_code,
        buyer_name_snapshot = excluded.buyer_name_snapshot,
        buyer_gstin_snapshot = excluded.buyer_gstin_snapshot,
        ship_to_name_snapshot = excluded.ship_to_name_snapshot,
        ship_to_address_snapshot = excluded.ship_to_address_snapshot,
        is_paid = excluded.is_paid,
        paid_at = excluded.paid_at,
        paid_amount = excluded.paid_amount,
        payment_batch_note = excluded.payment_batch_note,
        created_at = excluded.created_at
    `).run(
      payload.invoiceNumber,
      payload.invoiceKey,
      payload.invoiceDate,
      payload.vehicleNumber,
      payload.quantity,
      payload.amount,
      payload.nonTaxableValue,
      payload.taxableValue,
      payload.cgst,
      payload.sgst,
      payload.taxableAfterGst,
      payload.total,
      payload.buyer.Buyer_Code,
      payload.buyer.Buyer_Name,
      payload.buyer.GSTIN || '',
      payload.buyer.Ship_To_Name || '',
      payload.buyer.Ship_To_Address || '',
      existingInvoice?.is_paid ?? 0,
      existingInvoice?.paid_at || '',
      existingInvoice?.paid_amount ?? 0,
      existingInvoice?.payment_batch_note || '',
      normalizeTimestampToIso(existingInvoice?.created_at),
    )

    db.prepare('DELETE FROM invoice_lines WHERE invoice_number = ?').run(payload.invoiceNumber)

    const insertLine = db.prepare(`
      INSERT INTO invoice_lines (
        invoice_number,
        line_index,
        item_code,
        item_description_snapshot,
        hsn_code_snapshot,
        bags,
        bottles_per_bag,
        quantity,
        gross_rate,
        amount,
        non_taxable_rate,
        non_taxable_value,
        taxable_rate,
        taxable_value
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)

    payload.lines.forEach((line, index) => {
      insertLine.run(
        payload.invoiceNumber,
        index + 1,
        line.item.Item_Code,
        line.item.Description,
        line.item.HSN_Code || '',
        line.bags,
        line.bottlesPerBag,
        line.quantity,
        line.grossRate,
        line.amount,
        line.nonTaxableRate,
        line.nonTaxableValue,
        line.taxableRate,
        line.taxableValue,
      )
    })
    db.prepare(`UPDATE invoices SET buyer_address_line1_snapshot = ?,
      buyer_address_line2_snapshot = ?, buyer_address_line3_snapshot = ?,
      buyer_city_state_pin_snapshot = ? WHERE invoice_number = ?`).run(
      payload.buyer.Address_Line1 || '', payload.buyer.Address_Line2 || '',
      payload.buyer.Address_Line3 || '', payload.buyer.City_State_Pin || '', payload.invoiceNumber,
    )
    const revision = readInvoiceSnapshot(payload.invoiceKey).editRevision
    beforeCommit?.(revision)
    return revision
  })

  invoice.editRevision = persistInvoice(invoice)
  return invoice
}

async function generateAndSaveInvoice(input) {
  return withInvoiceMutation(() => generateAndSaveInvoiceLocked(input))
}

async function deleteInvoiceHistory(invoiceKey, editRevision) {
  const normalizedKey = normalizeInvoiceKey(invoiceKey)
  return withInvoiceMutation(async () => {
    await dbReady
    recoverPublications(db)
    return deleteInvoiceHistoryFromRepository(normalizedKey, editRevision)
  })
}

async function markUnpaidInvoicesPaid(password, batchRevision) {
  return withInvoiceMutation(async () => {
    await dbReady
    return markUnpaidInvoicesPaidInRepository(password, batchRevision)
  })
}

function creationRequest(input) {
  if (input.editInvoiceKey || input.requestId === undefined) return null
  if (typeof input.requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(input.requestId)) {
    throw new Error('Invalid invoice request ID.')
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([
    input.buyerCode, input.shipToOptionId, input.invoiceDate, input.vehicleNumber, input.review,
    input.lineItems?.map(line => [line.itemCode, line.bags]),
  ])).digest('hex')
  return { key: 'issue:' + input.requestId, fingerprint }
}

function replayCreation(request) {
  const row = db.prepare('SELECT setting_value FROM app_settings WHERE setting_key = ?').get(request.key)
  if (!row) return null
  const receipt = JSON.parse(row.setting_value)
  const existing = db.prepare('SELECT invoice_key FROM invoices WHERE invoice_number = ?').get(receipt.number)
  if (request.fingerprint !== receipt.fingerprint || !existing ||
      readInvoiceSnapshot(existing.invoice_key).editRevision !== receipt.revision) {
    const error = new Error('This request already issued an invoice. Check history before starting a new invoice.')
    error.statusCode = 409
    throw error
  }
  const invoice = buildInvoiceArtifactPayload(receipt.number)
  invoice.editRevision = receipt.revision
  invoice.shipToOptionId = receipt.shipToOptionId
  return invoiceResult(invoice, buildInvoiceFileTargets(invoice.invoiceDate, invoice.invoiceKey))
}

async function generateAndSaveInvoiceLocked(input) {
  await dbReady
  recoverPublications(db)
  const request = creationRequest(input)
  const replay = request && replayCreation(request)
  if (replay) return replay
  const invoicePayload = await buildInvoicePayload(input)
  const fileTargets = buildInvoiceFileTargets(invoicePayload.invoiceDate, invoicePayload.invoiceKey)
  const editInvoiceKey = invoicePayload.editInvoiceKey
  const previous = editInvoiceKey
    ? db.prepare('SELECT invoice_date FROM invoices WHERE invoice_key = ?').get(editInvoiceKey) : null
  const oldTargets = previous ? buildInvoiceFileTargets(previous.invoice_date, invoicePayload.invoiceKey) : null
  const publication = await stageInvoiceFiles(invoicePayload, fileTargets, oldTargets)
  try {
    await saveInvoiceHistory(invoicePayload, revision => {
      // Keep a small receipt, including after deletion, so retries never reuse a number.
      if (request) {
        const receipt = { fingerprint: request.fingerprint, number: invoicePayload.invoiceNumber,
          shipToOptionId: invoicePayload.shipToOptionId, revision }
        db.prepare('INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?)')
          .run(request.key, JSON.stringify(receipt))
      }
      publishFiles(publication, db)
    })
  } catch (error) {
    finishPublication(publication, db)
    throw error
  }
  try {
    finishPublication(publication, db)
  } catch {
    // The invoice is committed. Retain the journal for cleanup on the next
    // mutation/startup instead of reporting a failed save and inviting a retry.
    console.error('Invoice saved; publication cleanup will be retried.')
  }

  return invoiceResult(invoicePayload, fileTargets)
}

function invoiceResult(invoicePayload, fileTargets) {
  return {
    invoice: invoicePayload,
    files: {
      excel: `/downloads/excel/${fileTargets.excel.relativeUrlPath}`,
      pdf: `/downloads/pdf/${fileTargets.pdf.relativeUrlPath}`,
    },
  }
}

async function stageInvoiceFiles(invoicePayload, fileTargets, oldTargets) {
  const temporaryTargets = buildTemporaryInvoiceFileTargets(fileTargets)
  try {
    await Promise.all([
      fs.mkdir(fileTargets.excel.directoryPath, { recursive: true }),
      fs.mkdir(fileTargets.pdf.directoryPath, { recursive: true }),
    ])

    await generateExcelInvoice(invoicePayload, temporaryTargets.excel)
    await generatePdfInvoice(invoicePayload, temporaryTargets.pdf)
    return preparePublication(fileTargets, temporaryTargets, oldTargets)
  } catch (error) {
    await Promise.all([
      removeTemporaryFile(temporaryTargets.excel),
      removeTemporaryFile(temporaryTargets.pdf),
    ])
    throw error
  }
}

function buildTemporaryInvoiceFileTargets(fileTargets) {
  const suffix = `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  return {
    excel: path.join(fileTargets.excel.directoryPath, `${fileTargets.excel.filename}${suffix}`),
    pdf: path.join(fileTargets.pdf.directoryPath, `${fileTargets.pdf.filename}${suffix}`),
  }
}

async function removeTemporaryFile(filePath) {
  try {
    await fs.unlink(filePath)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw error
    }
  }
}

export {
  dbReady,
  readBuyers,
  readItems,
  readInvoiceHistory,
  readInvoiceDraft,
  deleteInvoiceHistory,
  readPaymentSummary,
  markUnpaidInvoicesPaid,
  createBuyer,
  updateBuyer,
  deleteBuyer,
  createItem,
  updateItem,
  deleteItem,
  buildInvoicePayload,
  generateAndSaveInvoice,
  saveInvoiceHistory,
  generateExcelInvoice,
  generatePdfInvoice,
  regenerateInvoiceArtifacts,
  buildInvoiceFileTargets,
}
