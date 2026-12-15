import assert from 'node:assert/strict'
import { after, before, beforeEach, afterEach, it } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { normalizeHsnCode } from './input-validation.js'
import { dbPath } from './config.js'
import { getBusinessDateString } from './date-utils.js'
import { dbReady, deleteInvoiceHistory, generateAndSaveInvoice } from './invoice-core.js'
import { buildEwayBulkJson, initEwayRepository, readEwayReadiness } from './eway-core.js'

let db, invoice
const today = getBusinessDateString()
before(async () => {
  await dbReady
  ;({ invoice } = await generateAndSaveInvoice({
    buyerCode: 'B001', shipToOptionId: 'bill_to', invoiceDate: today, vehicleNumber: 'MH12AB1234',
    lineItems: [{ itemCode: 'I001', bags: '1' }, { itemCode: 'I001', bags: '2' }],
  }))
  db = new DatabaseSync(dbPath)
  initEwayRepository(db)
})
beforeEach(() => db.exec('BEGIN'))
afterEach(() => db.exec('ROLLBACK'))
after(async () => {
  initEwayRepository(null)
  db.close()
  await deleteInvoiceHistory(invoice.invoiceKey, invoice.editRevision)
})

it('limits readiness to requested keys and their lines across 10,000 archived invoices', () => {
  const expected = readiness()
  db.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < 10000)
    INSERT INTO invoices (invoice_number, invoice_key, invoice_date, vehicle_number, quantity,
      amount, non_taxable_value, taxable_value, cgst, sgst, taxable_after_gst, total, buyer_code, buyer_name_snapshot)
    SELECT 'archive/'||n, 'archive-'||n, '2020-01-01', 'TEST', 1, 1, 0, 1, 0, 0, 1, 1, 'TEST', 'Test' FROM seq`)
  const page = readEwayReadiness([invoice.invoiceKey, invoice.invoiceKey])
  assert.equal(page.summary.total, 1)
  assert.deepEqual(page.invoices, [expected])
  assert.equal(readEwayReadiness([]).summary.total, 0)
  assert.throws(() => readEwayReadiness(Array(52).fill('test')), { statusCode: 400 })
})

function download() {
  return buildEwayBulkJson(invoice.invoiceKey, { distanceKm: 250 }).billLists[0]
}
function checkBlocked(message) {
  const entry = readEwayReadiness().invoices.find(row => row.invoiceKey === invoice.invoiceKey)
  assert.equal(entry.ready, false)
  assert.throws(download, message)
}

function readiness() {
  return readEwayReadiness().invoices.find(row => row.invoiceKey === invoice.invoiceKey)
}

it('checks NIC text limits on the actual exported values without truncating snapshots', () => {
  for (const [column, field, limit] of [
    ['buyer_name_snapshot', 'toTrdName', 100],
    ['buyer_address_line1_snapshot', 'toAddr1', 120],
    ['buyer_address_line2_snapshot', 'toAddr2', 120],
    ['vehicle_number', 'vehicleNo', 15],
  ]) {
    const set = db.prepare('UPDATE invoices SET ' + column + '=? WHERE invoice_key=?')
    set.run('X'.repeat(limit + 1), invoice.invoiceKey)
    checkBlocked(new RegExp(field))
    set.run('X'.repeat(limit), invoice.invoiceKey)
    assert.equal(download()[field].length, limit)
  }
  db.prepare("UPDATE invoices SET buyer_address_line3_snapshot='X' WHERE invoice_key=?").run(invoice.invoiceKey)
  checkBlocked(/toAddr2/)
})

it('blocks overlong product descriptions on later lines and invalid quantities', () => {
  const set = db.prepare('UPDATE invoice_lines SET item_description_snapshot=? WHERE invoice_number=? AND line_index=2')
  set.run('X'.repeat(101), invoice.invoiceNumber)
  checkBlocked(/productDesc/)
  set.run('X'.repeat(100), invoice.invoiceNumber)
  assert.equal(download().itemList[1].productDesc.length, 100)
  db.prepare('UPDATE invoice_lines SET quantity=0 WHERE invoice_number=?').run(invoice.invoiceNumber)
  db.prepare('UPDATE invoices SET quantity=0 WHERE invoice_key=?').run(invoice.invoiceKey)
  checkBlocked(/quantity/i)
})

it('keeps multiword places separate from street, PIN and state text', () => {
  const set = db.prepare('UPDATE invoices SET buyer_city_state_pin_snapshot=? WHERE invoice_key=?')
  set.run('Navi Mumbai, Maharashtra 400 703', invoice.invoiceKey)
  assert.equal(download().toPlace, 'Navi Mumbai')
  set.run('X'.repeat(51) + ' Maharashtra 400703', invoice.invoiceKey)
  checkBlocked(/toPlace/)
  const ship = db.prepare("UPDATE invoices SET ship_to_name_snapshot='Depot', ship_to_address_snapshot=? WHERE invoice_key=?")
  ship.run('Plot 12, Greater Noida, Uttar Pradesh 201310', invoice.invoiceKey)
  assert.equal(download().toPlace, 'Greater Noida')
  ship.run('Sector 9, New Delhi 110001', invoice.invoiceKey)
  assert.equal(download().toPlace, 'New Delhi')
})

it('rejects conflicting billing states, ambiguous delivery states and malformed PINs', () => {
  db.prepare("UPDATE invoices SET buyer_city_state_pin_snapshot='Bengaluru Karnataka 560001' WHERE invoice_key=?").run(invoice.invoiceKey)
  checkBlocked(/ship_to_state|state conflict/i)
  const ship = db.prepare("UPDATE invoices SET ship_to_name_snapshot='Depot', ship_to_address_snapshot=? WHERE invoice_key=?")
  ship.run('Pune, Karnataka, Maharashtra 411046', invoice.invoiceKey)
  checkBlocked(/ship_to_state/)
  for (const pin of ['1411046', '011046', '411046, 411047']) {
    ship.run('Pune Maharashtra ' + pin, invoice.invoiceKey)
    checkBlocked(/ship_to_pincode/)
  }
})

it('requires supported HSN lengths, preserves leading zeroes and honors the configured minimum', () => {
  for (const code of ['12345', '1234567', '0000']) assert.throws(() => normalizeHsnCode(code), /HSN/)
  assert.equal(normalizeHsnCode('070100'), '070100')
  db.prepare("UPDATE invoice_lines SET hsn_code_snapshot='000000' WHERE invoice_number=?").run(invoice.invoiceNumber)
  checkBlocked(/valid HSN/)
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { normalizeHsnCode } from './server/input-validation.js'
    import assert from 'node:assert/strict'
    assert.throws(() => normalizeHsnCode('7010'), /HSN/)
    assert.equal(normalizeHsnCode('070100'), '070100')
    assert.equal(normalizeHsnCode('70109000'), '70109000')
  `], { env: { ...process.env, EWAY_MIN_HSN_DIGITS: '6' }, encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
})

it('requires an explicit distance for an unrelated delivery or ambiguous buyer', () => {
  db.prepare("INSERT OR IGNORE INTO eway_ambiguous_buyer_distances (buyer_code) VALUES ('B001')").run()
  assert.equal(readiness().distanceSource, 'ambiguous-buyer')
  db.prepare("DELETE FROM eway_ambiguous_buyer_distances WHERE buyer_code='B001'").run()
  db.prepare("UPDATE invoices SET ship_to_name_snapshot='Depot', ship_to_address_snapshot='Bengaluru Karnataka 560001' WHERE invoice_key=?").run(invoice.invoiceKey)
  assert.ok(readiness().missingFields.includes('distance_km'))
  assert.equal(download().transDistance, 250)
})

it('does not treat preloaded serial-number distances as verified routes', () => {
  const key = '105-2026-27'
  db.prepare("UPDATE invoices SET invoice_key=?,buyer_code='OTHER' WHERE invoice_key=?").run(key, invoice.invoiceKey)
  db.prepare('INSERT OR REPLACE INTO eway_invoice_distances (invoice_key,distance_km) VALUES (?,246)').run(key)
  assert.throws(() => buildEwayBulkJson(key), /distance_km/)
  assert.equal(buildEwayBulkJson(key, { distanceKm: 52 }).billLists[0].transDistance, 52)
})

it('rejects an oversized amount even when all totals reconcile', () => {
  db.prepare('UPDATE invoice_lines SET taxable_value=1e18 WHERE invoice_number=?').run(invoice.invoiceNumber)
  db.prepare('UPDATE invoices SET taxable_value=2e18, cgst=1.8e17, sgst=1.8e17, total=2.36e18+non_taxable_value WHERE invoice_key=?').run(invoice.invoiceKey)
  checkBlocked(/taxableAmount|totalValue/)
})

it('never exports invalid stored or manually supplied distances', () => {
  db.prepare("UPDATE eway_buyer_distances SET distance_km=4001 WHERE buyer_code='B001'").run()
  assert.ok(readiness().missingFields.includes('distance_km'))
  for (const distanceKm of [0, -1, 1.5, 4001, 'invalid', '1e2', '0x50', ['20']]) {
    assert.throws(() => buildEwayBulkJson(invoice.invoiceKey, { distanceKm }), /distance/i)
  }
  assert.equal(buildEwayBulkJson(invoice.invoiceKey, { distanceKm: 4000 }).billLists[0].transDistance, 4000)
})

it('exports one quantity per physical line, the assessable margin and the issued total', () => {
  const [first, second] = db.prepare('SELECT id FROM invoice_lines WHERE invoice_number=? ORDER BY line_index').all(invoice.invoiceNumber)
  db.prepare('UPDATE invoice_lines SET quantity=30000, taxable_value=3000, non_taxable_value=76000.15, hsn_code_snapshot=? WHERE id=?').run('070100', first.id)
  db.prepare('UPDATE invoice_lines SET quantity=100, taxable_value=0, non_taxable_value=500.05 WHERE id=?').run(second.id)
  db.prepare('UPDATE invoices SET quantity=30100, taxable_value=3000, non_taxable_value=76500.20, cgst=270, sgst=270, total=80040.20 WHERE invoice_key=?').run(invoice.invoiceKey)
  const bill = download()
  assert.deepEqual(bill.itemList.map(i => [i.quantity, i.taxableAmount, i.hsnCode]), [[30000, 3000, '070100'], [100, 0, '7010']])
  assert.deepEqual([bill.mainHsnCode, bill.totalValue, bill.OthValue, bill.cgstValue, bill.sgstValue, bill.totInvValue],
    ['070100', 3000, 76500.20, 270, 270, 80040.20])
  assert.equal(bill.toGstin, '27ABCDE1234F1Z5')
  const components = [bill.totalValue, bill.cgstValue, bill.sgstValue, bill.igstValue,
    bill.cessValue, bill.TotNonAdvolVal, bill.OthValue]
  assert.equal(components.reduce((sum, value) => sum + Math.round(value * 100), 0), Math.round(bill.totInvValue * 100))
})

it('exports zero Other Amount for a fully taxable invoice and blocks inconsistent saved line values', () => {
  db.prepare('UPDATE invoices SET total=ROUND(total-non_taxable_value, 2), non_taxable_value=0 WHERE invoice_key=?').run(invoice.invoiceKey)
  checkBlocked(/non-taxable line values/)
  db.prepare('UPDATE invoice_lines SET non_taxable_value=0 WHERE invoice_number=?').run(invoice.invoiceNumber)
  assert.equal(download().OthValue, 0)
})

it('uses the Indian calendar date for the inclusive 180-day generation window', () => {
  const setAge = days => db.prepare('UPDATE invoices SET invoice_date=? WHERE invoice_key=?')
    .run(new Date(Date.parse(today) - days * 86400000).toISOString().slice(0, 10), invoice.invoiceKey)
  setAge(180)
  assert.ok(download())
  setAge(181)
  checkBlocked(/older than 180 days/)
  setAge(-1)
  checkBlocked(/future/)
})

it('keeps the billing state separate from an explicit delivery state and flags unresolved delivery', () => {
  const ship = db.prepare("UPDATE invoices SET ship_to_name_snapshot='Warehouse', ship_to_address_snapshot=? WHERE invoice_key=?")
  ship.run('Bengaluru, Karnataka 560001', invoice.invoiceKey)
  const bill = download()
  assert.deepEqual([bill.transType, bill.toStateCode, bill.actualToStateCode, bill.toPlace], [2, 27, 29, 'Bengaluru'])
  ship.run('Waluj 431136', invoice.invoiceKey)
  assert.equal(download().actualToStateCode, 27)
  ship.run('Warehouse 560001', invoice.invoiceKey)
  checkBlocked(/ship_to_state/)
})

it('requires a verified HSN and consistent saved invoice taxes', () => {
  db.prepare("UPDATE invoice_lines SET hsn_code_snapshot='' WHERE invoice_number=?").run(invoice.invoiceNumber)
  checkBlocked(/valid HSN/)
  db.prepare("UPDATE invoice_lines SET hsn_code_snapshot='7010' WHERE invoice_number=?").run(invoice.invoiceNumber)
  db.prepare('UPDATE invoices SET cgst=0 WHERE invoice_key=?').run(invoice.invoiceKey)
  checkBlocked(/GST amounts/)
  db.prepare("UPDATE invoices SET buyer_gstin_snapshot='29ABCDE1234F1Z5' WHERE invoice_key=?").run(invoice.invoiceKey)
  checkBlocked(/IGST/)
})
