import assert from 'node:assert/strict'
import fs from 'node:fs'
import { before, it } from 'node:test'
import { DatabaseSync } from 'node:sqlite'

let core, eway, dbPath
const input = {
  buyerCode: 'B001', shipToOptionId: 'bill_to', vehicleNumber: 'MH12AB1234',
  invoiceDate: '2028-05-01', lineItems: [{ itemCode: 'I001', bags: '1' }],
}
before(async () => {
  core = await import('./invoice-core.js')
  eway = await import('./eway-core.js')
  ;({ dbPath } = await import('./config.js'))
  await core.dbReady
})

it('rejects a stale delete after identical reissue under the same gapless number', async () => {
  const { invoice } = await core.generateAndSaveInvoice(input)
  const key = invoice.invoiceKey
  const original = (await core.readInvoiceHistory()).find(row => row.invoiceKey === key)
  await core.deleteInvoiceHistory(key, original.editRevision)
  const { invoice: replacement } = await core.generateAndSaveInvoice(input)
  assert.equal(replacement.invoiceKey, key)
  await assert.rejects(core.deleteInvoiceHistory(key, original.editRevision), { statusCode: 409 })
  await assert.rejects(core.deleteInvoiceHistory(key), { statusCode: 409 })
  const draft = await core.readInvoiceDraft(key)
  assert.notEqual(draft.editRevision, original.editRevision)
  for (const target of Object.values(core.buildInvoiceFileTargets(input.invoiceDate, key))) {
    assert.ok(fs.existsSync(target.absolutePath))
  }
  await core.deleteInvoiceHistory(key, draft.editRevision)
})

it('requires an edit revision and rechecks it inside the save transaction', async () => {
  const { invoice } = await core.generateAndSaveInvoice(input)
  const edit = { ...input, editInvoiceKey: invoice.invoiceKey }
  await assert.rejects(core.buildInvoicePayload(edit), { statusCode: 409 })
  const draft = await core.readInvoiceDraft(invoice.invoiceKey)
  const stale = await core.buildInvoicePayload({ ...edit, editRevision: draft.editRevision })
  await core.generateAndSaveInvoice({ ...edit, editRevision: draft.editRevision, vehicleNumber: 'MH12ZZ9999' })
  await assert.rejects(core.saveInvoiceHistory(stale), { statusCode: 409 })
  assert.equal((await core.readInvoiceDraft(invoice.invoiceKey)).vehicleNumber, 'MH12ZZ9999')
})

it('gives simultaneous creations distinct numbers and preserves both invoices', async () => {
  const results = await Promise.all([
    core.generateAndSaveInvoice(input),
    core.generateAndSaveInvoice({ ...input, vehicleNumber: 'MH12CD5678' }),
  ])
  assert.notEqual(results[0].invoice.invoiceKey, results[1].invoice.invoiceKey)
  for (const result of results) {
    assert.equal((await core.readInvoiceDraft(result.invoice.invoiceKey)).vehicleNumber, result.invoice.vehicleNumber)
  }
})

it('rejects a stale creation payload instead of treating it as an edit', async () => {
  const first = await core.buildInvoicePayload(input)
  const second = await core.buildInvoicePayload(input)
  await core.saveInvoiceHistory(first)
  await assert.rejects(core.saveInvoiceHistory(second), /no longer available/)
})

it('rolls back an invoice and number when the second file cannot be published', async () => {
  const request = { ...input, requestId: 'publication-retry-01' }
  const candidate = await core.buildInvoicePayload(input)
  const originalRename = fs.renameSync
  fs.renameSync = (from, to) => {
    if (to.endsWith('.pdf')) throw new Error('Injected PDF publication failure')
    return originalRename(from, to)
  }
  try {
    await assert.rejects(core.generateAndSaveInvoice(request), /Injected PDF/)
  } finally { fs.renameSync = originalRename }
  await assert.rejects(core.readInvoiceDraft(candidate.invoiceKey), /not found/)
  assert.equal((await core.buildInvoicePayload(input)).invoiceKey, candidate.invoiceKey)
  const targets = core.buildInvoiceFileTargets(candidate.invoiceDate, candidate.invoiceKey)
  assert.equal(fs.existsSync(targets.excel.absolutePath), false)
  assert.equal(fs.existsSync(targets.pdf.absolutePath), false)
  const retry = await core.generateAndSaveInvoice(request)
  assert.equal(retry.invoice.invoiceKey, candidate.invoiceKey)
  await core.deleteInvoiceHistory(retry.invoice.invoiceKey, retry.invoice.editRevision)
})

it('restores original bytes and invoice data after a failed edit publication', async () => {
  const saved = await core.generateAndSaveInvoice(input)
  const targets = core.buildInvoiceFileTargets(saved.invoice.invoiceDate, saved.invoice.invoiceKey)
  const excel = fs.readFileSync(targets.excel.absolutePath)
  const pdf = fs.readFileSync(targets.pdf.absolutePath)
  const originalRename = fs.renameSync
  fs.renameSync = (from, to) => {
    if (to.endsWith('.pdf')) throw new Error('Injected edit failure')
    return originalRename(from, to)
  }
  try {
    await assert.rejects(core.generateAndSaveInvoice({ ...input,
      editRevision: saved.invoice.editRevision, editInvoiceKey: saved.invoice.invoiceKey, vehicleNumber: 'MH12ZZ9999' }), /Injected edit/)
  } finally { fs.renameSync = originalRename }
  assert.equal((await core.readInvoiceDraft(saved.invoice.invoiceKey)).vehicleNumber, input.vehicleNumber)
  assert.deepEqual(fs.readFileSync(targets.excel.absolutePath), excel)
  assert.deepEqual(fs.readFileSync(targets.pdf.absolutePath), pdf)
})

it('cleans the old month after an edit and deletes the new month files', async () => {
  const saved = await core.generateAndSaveInvoice(input)
  const old = core.buildInvoiceFileTargets(saved.invoice.invoiceDate, saved.invoice.invoiceKey)
  const edited = await core.generateAndSaveInvoice({ ...input,
    invoiceDate: '2028-06-01', editRevision: saved.invoice.editRevision, editInvoiceKey: saved.invoice.invoiceKey })
  const current = core.buildInvoiceFileTargets(edited.invoice.invoiceDate, edited.invoice.invoiceKey)
  for (const kind of ['excel', 'pdf']) {
    assert.equal(fs.existsSync(old[kind].absolutePath), false)
    assert.equal(fs.existsSync(current[kind].absolutePath), true)
  }
  await core.deleteInvoiceHistory(saved.invoice.invoiceKey, edited.invoice.editRevision)
  for (const kind of ['excel', 'pdf']) assert.equal(fs.existsSync(current[kind].absolutePath), false)
})

it('preserves payment tracking on edits and protects older invoice numbers', async () => {
  const first = await core.generateAndSaveInvoice(input)
  const latest = await core.generateAndSaveInvoice(input)
  await assert.rejects(core.deleteInvoiceHistory(first.invoice.invoiceKey), /only the latest/)
  const db = new DatabaseSync(dbPath)
  try {
    db.prepare("UPDATE invoices SET is_paid = 1, paid_at = '2028-05-02', paid_amount = 100, payment_batch_note = 'test payment' WHERE invoice_key = ?")
      .run(latest.invoice.invoiceKey)
    const updated = await core.generateAndSaveInvoice({ ...input, editRevision: latest.invoice.editRevision, editInvoiceKey: latest.invoice.invoiceKey, vehicleNumber: 'MH12XY9876' })
    const payment = db.prepare('SELECT is_paid, paid_at, paid_amount, payment_batch_note FROM invoices WHERE invoice_key = ?').get(latest.invoice.invoiceKey)
    assert.deepEqual({ ...payment }, { is_paid: 1, paid_at: '2028-05-02', paid_amount: 100, payment_batch_note: 'test payment' })
    await core.deleteInvoiceHistory(latest.invoice.invoiceKey, updated.invoice.editRevision)
  } finally { db.close() }
  assert.equal((await core.buildInvoicePayload(input)).invoiceKey, latest.invoice.invoiceKey)
})

it('never inherits an orphan distance and keeps a verified distance only for the same route', async () => {
  const candidate = await core.buildInvoicePayload(input)
  const db = new DatabaseSync(dbPath)
  const distance = () => eway.readEwayReadiness().invoices.find(row => row.invoiceKey === candidate.invoiceKey).distanceKm
  try {
    const set = db.prepare('INSERT OR REPLACE INTO eway_invoice_distances (invoice_key,distance_km) VALUES (?,?)')
    set.run(candidate.invoiceKey, 333)
    const { invoice } = await core.generateAndSaveInvoice(input)
    assert.notEqual(distance(), 333)
    set.run(invoice.invoiceKey, 222)
    const edit = { ...input, editInvoiceKey: invoice.invoiceKey, editRevision: invoice.editRevision }
    const changed = await core.generateAndSaveInvoice({ ...edit, vehicleNumber: 'MH12ZZ9999' })
    assert.equal(distance(), 222)
    const moved = await core.generateAndSaveInvoice({ ...edit, buyerCode: 'B008', editRevision: changed.invoice.editRevision })
    assert.equal(distance(), 250)
    await core.deleteInvoiceHistory(invoice.invoiceKey, moved.invoice.editRevision)
  } finally { db.close() }
})

it('preserves buyer and destination snapshots after master edits', async () => {
  const invoiceDate = (await import('./date-utils.js')).getBusinessDateString()
  const saved = await core.generateAndSaveInvoice({ ...input, invoiceDate })
  const before = eway.buildEwayBulkJson(saved.invoice.invoiceKey)
  const draft = await core.readInvoiceDraft(saved.invoice.invoiceKey)
  const buyer = (await core.readBuyers()).find((entry) => entry.Buyer_Code === input.buyerCode)
  try {
    core.updateBuyer(buyer.Buyer_Code, { ...buyer, Buyer_Name: 'Changed Buyer',
      City_State_Pin: 'Mumbai Maharashtra 400001', Ship_To_Name: 'New Warehouse',
      Ship_To_Address: 'Mumbai Maharashtra 400001' })
    assert.deepEqual(eway.buildEwayBulkJson(saved.invoice.invoiceKey), before)
    assert.deepEqual((await core.readInvoiceDraft(saved.invoice.invoiceKey)).buyerSnapshot, draft.buyerSnapshot)
  } finally { core.updateBuyer(buyer.Buyer_Code, buyer) }
})

it('recovers uncommitted files and completes cleanup for committed publications', async () => {
  const { preparePublication, publishFiles, recoverPublications } = await import('./invoice-publication.js')
  const saved = await core.generateAndSaveInvoice(input)
  const targets = core.buildInvoiceFileTargets(input.invoiceDate, saved.invoice.invoiceKey)
  const before = fs.readFileSync(targets.excel.absolutePath)
  const temporary = { excel: `${targets.excel.absolutePath}.recovery`, pdf: `${targets.pdf.absolutePath}.recovery` }
  const db = new DatabaseSync(dbPath)
  try {
    for (const committed of [false, true]) {
      fs.writeFileSync(temporary.excel, 'replacement excel')
      fs.writeFileSync(temporary.pdf, 'replacement pdf')
      const journal = preparePublication(targets, temporary)
      db.exec('BEGIN IMMEDIATE')
      publishFiles(journal, db)
      db.exec(committed ? 'COMMIT' : 'ROLLBACK')
      recoverPublications(db)
      assert.deepEqual(fs.readFileSync(targets.excel.absolutePath), committed ? Buffer.from('replacement excel') : before)
      assert.equal(fs.existsSync(journal.directory), false)
    }
  } finally { db.close() }
})

it('deletes child invoice lines when invoice is deleted', async () => {
  const saved = await core.generateAndSaveInvoice(input)
  const db = new DatabaseSync(dbPath)
  try {
    const linesBefore = db.prepare('SELECT COUNT(*) AS count FROM invoice_lines WHERE invoice_number = ?').get(saved.invoice.invoiceNumber).count
    assert.ok(linesBefore > 0, 'lines should exist before delete')
    await core.deleteInvoiceHistory(saved.invoice.invoiceKey, saved.invoice.editRevision)
    const linesAfter = db.prepare('SELECT COUNT(*) AS count FROM invoice_lines WHERE invoice_number = ?').get(saved.invoice.invoiceNumber).count
    assert.equal(linesAfter, 0, 'lines should be deleted when invoice is deleted')
  } finally { db.close() }
})

it('refuses to issue a PDF with a partially erased buyer name and preserves the next serial', async () => {
  const buyer = (await core.readBuyers()).find(row => row.Buyer_Code === input.buyerCode)
  const next = (await core.buildInvoicePayload(input)).invoiceNumber
  try {
    core.updateBuyer(input.buyerCode, { ...buyer, Buyer_Name: 'Test पुणे' })
    await assert.rejects(core.generateAndSaveInvoice(input), { statusCode: 400, message: /PDF.*U\+092A/i })
    assert.equal((await core.buildInvoicePayload(input)).invoiceNumber, next)
    for (const target of Object.values(core.buildInvoiceFileTargets(input.invoiceDate, next.replace('/', '-')))) {
      assert.equal(fs.existsSync(target.absolutePath), false)
    }
  } finally {
    core.updateBuyer(input.buyerCode, buyer)
  }
})

it('leaves both archived files intact if the historical PDF cannot be rendered', async () => {
  const { invoice } = await core.generateAndSaveInvoice(input)
  const targets = core.buildInvoiceFileTargets(input.invoiceDate, invoice.invoiceKey)
  const excel = fs.readFileSync(targets.excel.absolutePath)
  const pdf = fs.readFileSync(targets.pdf.absolutePath)
  const db = new DatabaseSync(dbPath)
  try {
    db.prepare('UPDATE invoices SET buyer_name_snapshot=? WHERE invoice_key=?').run('Test पुणे', invoice.invoiceKey)
    await assert.rejects(core.regenerateInvoiceArtifacts(invoice.invoiceNumber, invoice.invoiceKey), /PDF.*U\+092A/i)
    assert.ok(fs.readFileSync(targets.excel.absolutePath).equals(excel), 'archived Excel was overwritten')
    assert.ok(fs.readFileSync(targets.pdf.absolutePath).equals(pdf), 'archived PDF was overwritten')
  } finally {
    db.prepare('UPDATE invoices SET buyer_name_snapshot=? WHERE invoice_key=?').run(invoice.buyer.Buyer_Name, invoice.invoiceKey)
    db.close()
    await core.deleteInvoiceHistory(invoice.invoiceKey, invoice.editRevision)
  }
})

it('generates PDF with special characters and overlong words without throwing', async () => {
  const buyer = (await core.readBuyers()).find(row => row.Buyer_Code === input.buyerCode)
  try {
    core.updateBuyer(input.buyerCode, { ...buyer, Buyer_Name: 'Café & Co. – ' + 'W'.repeat(95) })
    const { invoice } = await core.generateAndSaveInvoice(input)
    assert.ok(invoice.invoiceKey)
    await core.deleteInvoiceHistory(invoice.invoiceKey, invoice.editRevision)
  } finally {
    core.updateBuyer(input.buyerCode, buyer)
  }
})

it('generates Excel invoice with both active formulas and cached result values', async () => {
  const saved = await core.generateAndSaveInvoice(input)
  try {
    const targets = core.buildInvoiceFileTargets(saved.invoice.invoiceDate, saved.invoice.invoiceKey)
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.readFile(targets.excel.absolutePath)
    const sheet = wb.getWorksheet(1)
    
    const f13 = sheet.getCell('F13')
    assert.ok(f13.formula, 'F13 should have formula')
    assert.ok(typeof f13.result === 'number' && f13.result > 0, 'F13 should have non-empty numeric cached result')

    const d21 = sheet.getCell('D21')
    assert.ok(d21.formula, 'D21 should have SUM formula')
    assert.ok(typeof d21.result === 'number' && d21.result > 0, 'D21 should have quantity cached result')

    const j28 = sheet.getCell('J28')
    assert.ok(j28.formula, 'J28 should have total formula')
    assert.ok(typeof j28.result === 'number' && j28.result > 0, 'J28 should have grand total cached result')
  } finally {
    await core.deleteInvoiceHistory(saved.invoice.invoiceKey, saved.invoice.editRevision)
  }
})
