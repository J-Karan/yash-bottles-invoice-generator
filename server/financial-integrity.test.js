import assert from 'node:assert/strict'
import { before, it } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { inflateSync } from 'node:zlib'
import ExcelJS from 'exceljs'
import { calculateInvoiceDetails } from '../src/invoice-utils.js'
import { getBusinessDateString } from './date-utils.js'
import { buildInvoiceLines } from './invoice-rules.js'

let core, eway
const input = { buyerCode: 'LOCAL', shipToOptionId: 'bill_to', vehicleNumber: 'MH01TEST01',
  invoiceDate: getBusinessDateString(), lineItems: [{ itemCode: 'A', bags: '1' }] }

before(async () => {
  assert.equal(process.env.INVOICE_TEST_RUNTIME, '1')
  process.env.INVOICE_RUNTIME_DIR = fs.mkdtempSync(path.join(process.env.INVOICE_RUNTIME_DIR, 'finance-'))
  const masters = path.join(process.env.INVOICE_RUNTIME_DIR, 'data', 'masters')
  fs.mkdirSync(masters, { recursive: true })
  fs.writeFileSync(path.join(masters, 'Buyers_Master.csv'),
    'Buyer_Code,Buyer_Name,City_State_Pin,GSTIN\nLOCAL,Café Test,Pune Maharashtra 411046,27ABCDE1234F1Z5\nAWAY,Other,Bengaluru Karnataka 560001,29ABCDE1234F1Z5')
  fs.writeFileSync(path.join(masters, 'Items_Master.csv'),
    'Item_Code,Description,HSN_Code,Gross_Rate,Non_Taxable_Rate,Bottles_Per_Bag\nA,Test,70109000,26.50,0,1\nBIG,Large,70109000,200000,200000,1\nBAD,Invalid,70109000,10,2,0')
  core = await import('./invoice-core.js')
  eway = await import('./eway-core.js')
  await core.dbReady
})

function readPdfText(file) {
  const pdf = fs.readFileSync(file, 'latin1')
  const texts = []
  for (const stream of pdf.matchAll(/stream\r?\n([\s\S]+?)\r?\nendstream/g)) {
    const content = inflateSync(Buffer.from(stream[1], 'latin1')).toString()
    for (const text of content.matchAll(/<([0-9a-f]+)> Tj/gi)) texts.push(Buffer.from(text[1], 'hex').toString('latin1'))
  }
  return texts
}

it('prints the full crore amount and paise in the issued PDF', async () => {
  const { invoice } = await core.generateAndSaveInvoice({
    ...input, lineItems: [{ itemCode: 'BIG', bags: '100000' }, ...input.lineItems],
  })
  assert.equal(invoice.total, 20000000031.28)
  const files = core.buildInvoiceFileTargets(input.invoiceDate, invoice.invoiceKey)
  const words = readPdfText(files.pdf.absolutePath).join(' ').match(/Amount In Words: (.*?) Only/)
  assert.equal(words?.[1], 'Two Thousand Crore Thirty One Rupees and Twenty Eight Paise')
})

it('rounds each tax half up in preview, saved amounts, workbook, PDF and E-way', async () => {
  const { computedTotals } = calculateInvoiceDetails(input.lineItems, await core.readItems())
  assert.deepEqual([computedTotals.cgst, computedTotals.sgst, computedTotals.total], [2.39, 2.39, 31.28])
  const { invoice } = await core.generateAndSaveInvoice(input)
  const { savedTotals } = await core.readInvoiceDraft(invoice.invoiceKey)
  assert.deepEqual([savedTotals.cgst, savedTotals.sgst, savedTotals.total], [2.39, 2.39, 31.28])
  const files = core.buildInvoiceFileTargets(input.invoiceDate, invoice.invoiceKey)
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(files.excel.absolutePath)
  assert.deepEqual(['J24', 'J25', 'J28'].map(cell => book.worksheets[0].getCell(cell).result), [2.39, 2.39, 31.28])
  const texts = readPdfText(files.pdf.absolutePath)
  assert.equal(texts.filter(t => t === '2.39').length, 2)
  assert.ok(texts.includes('31.28'))
  assert.ok(texts.includes('Café Test'))
  const bill = eway.buildEwayBulkJson(invoice.invoiceKey, { distanceKm: 10 }).billLists[0]
  assert.deepEqual([bill.cgstValue, bill.sgstValue, bill.totInvValue], [2.39, 2.39, 31.28])
})

it('rejects unusable imported packs and rates before reserving a number', async () => {
  const next = (await core.buildInvoicePayload(input)).invoiceKey
  await assert.rejects(core.generateAndSaveInvoice({ ...input, lineItems: [{ itemCode: 'BAD', bags: 1 }] }), /pack|bottles/i)
  const item = (await core.readItems()).find(i => i.Item_Code === 'A')
  for (const invalid of [{ Bottles_Per_Bag: 1.5 }, { Gross_Rate: 'invalid' }, { Non_Taxable_Rate: -1 }]) {
    assert.throws(() => buildInvoiceLines(input.lineItems, [{ ...item, ...invalid }]))
  }
  assert.equal((await core.buildInvoicePayload(input)).invoiceKey, next)
})

it('blocks unsupported billing before issuing a number and allows a different shipping state', async () => {
  const next = (await core.buildInvoicePayload(input)).invoiceKey
  await assert.rejects(core.generateAndSaveInvoice({ ...input, buyerCode: 'AWAY' }), /IGST/)
  const buyer = (await core.readBuyers()).find(b => b.Buyer_Code === 'LOCAL')
  core.updateBuyer('LOCAL', { ...buyer, Ship_To_Name: 'Depot', Ship_To_Address: 'Bengaluru Karnataka 560001' })
  const { invoice } = await core.generateAndSaveInvoice({ ...input, shipToOptionId: 'master_ship_to' })
  assert.equal(invoice.invoiceKey, next)
  assert.equal(invoice.buyer.Ship_To_Name, 'Depot')
})

it('rejects a changed unpaid batch even when the count and fee stayed equal', async () => {
  const { invoice } = await core.generateAndSaveInvoice(input)
  const reviewed = await core.readPaymentSummary()
  await core.deleteInvoiceHistory(invoice.invoiceKey, invoice.editRevision)
  await core.generateAndSaveInvoice(input)
  const pay = revision => core.markUnpaidInvoicesPaid(process.env.PAYMENT_PASSWORD, revision)
  await assert.rejects(pay(reviewed.batchRevision), { statusCode: 409 })
  const replacement = await core.readPaymentSummary()
  assert.equal(replacement.unpaidInvoices, reviewed.unpaidInvoices)
  await core.generateAndSaveInvoice(input)
  await assert.rejects(pay(replacement.batchRevision), { statusCode: 409 })
  await assert.rejects(pay(undefined), { statusCode: 409 })
  const current = await core.readPaymentSummary()
  await assert.rejects(core.markUnpaidInvoicesPaid('', current.batchRevision), { statusCode: 401 })
  assert.equal((await pay(current.batchRevision)).markedCount, reviewed.unpaidInvoices + 1)
  assert.equal((await core.readPaymentSummary()).amountDue, 0)
})

it('returns one committed invoice on concurrent retries, with durable protection after deletion', async () => {
  const request = { ...input, requestId: 'finance-test-retry-01' }
  const [first, retry] = await Promise.all([core.generateAndSaveInvoice(request), core.generateAndSaveInvoice(request)])
  assert.equal(retry.invoice.invoiceKey, first.invoice.invoiceKey)
  assert.deepEqual(retry.files, first.files)
  await assert.rejects(core.generateAndSaveInvoice({ ...request, vehicleNumber: 'MH01TEST02' }), { statusCode: 409 })
  await core.deleteInvoiceHistory(first.invoice.invoiceKey, first.invoice.editRevision)
  const replacement = await core.generateAndSaveInvoice({ ...request, requestId: 'finance-test-retry-02' })
  assert.equal(replacement.invoice.invoiceKey, first.invoice.invoiceKey)
  await assert.rejects(core.generateAndSaveInvoice(request), { statusCode: 409 })
})

it('preserves an issued 2.38 tax snapshot on a vehicle-only edit', async () => {
  const { invoice } = await core.generateAndSaveInvoice(input)
  const db = new DatabaseSync((await import('./config.js')).dbPath)
  try {
    db.prepare('UPDATE invoices SET cgst=2.38,sgst=2.38,taxable_after_gst=31.26,total=31.26 WHERE invoice_key=?').run(invoice.invoiceKey)
  } finally { db.close() }
  const draft = await core.readInvoiceDraft(invoice.invoiceKey)
  const edited = await core.generateAndSaveInvoice({ ...draft, editInvoiceKey: draft.invoiceKey, vehicleNumber: 'MH01TEST03' })
  assert.equal(edited.invoice.total, 31.26)
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(core.buildInvoiceFileTargets(input.invoiceDate, invoice.invoiceKey).excel.absolutePath)
  assert.equal(book.worksheets[0].getCell('J24').value, 2.38)
  const bill = eway.buildEwayBulkJson(invoice.invoiceKey, { distanceKm: 10 }).billLists[0]
  assert.deepEqual([bill.cgstValue, bill.sgstValue, bill.totInvValue], [2.38, 2.38, 31.26])
  const mismatch = new DatabaseSync((await import('./config.js')).dbPath)
  try {
    mismatch.prepare('UPDATE invoices SET sgst=2.39,total=31.27 WHERE invoice_key=?').run(invoice.invoiceKey)
    assert.throws(() => eway.buildEwayBulkJson(invoice.invoiceKey, { distanceKm: 10 }), /GST amounts/)
  } finally { mismatch.close() }
})
