import assert from 'node:assert/strict'
import { after, before, beforeEach, afterEach, it } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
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
  await deleteInvoiceHistory(invoice.invoiceKey)
})

function download() {
  return buildEwayBulkJson(invoice.invoiceKey, { distanceKm: 250 }).billLists[0]
}
function checkBlocked(message) {
  const entry = readEwayReadiness().invoices.find(row => row.invoiceKey === invoice.invoiceKey)
  assert.equal(entry.ready, false)
  assert.throws(download, message)
}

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
