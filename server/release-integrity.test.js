import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { before, it } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import JSZip from 'jszip'
import { dbPath } from './config.js'
import * as core from './invoice-core.js'
import { app } from './app.js'
import { prepareDeletion, publishFiles, recoverPublications } from './invoice-publication.js'
import { repairArchivedExcel } from './repair-excel.js'

const input = { buyerCode: 'B001', shipToOptionId: 'bill_to', vehicleNumber: 'MH01TEST01',
  invoiceDate: '2038-06-01', lineItems: [{ itemCode: 'I001', bags: '1' }] }
before(() => core.dbReady)

it('preserves historical rates and parties through the authenticated edit API', async () => {
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const headers = { 'Content-Type': 'application/json' }
  async function post(url, data) {
    return fetch(base + url, { method: 'POST', headers, body: JSON.stringify(data) })
  }
  const [item] = await core.readItems()
  const buyer = (await core.readBuyers()).find(b => b.Buyer_Code === input.buyerCode)
  try {
    assert.deepEqual(await (await fetch(base + '/api/health')).json(), { ok: true, storage: 'sqlite' })
    const login = await post('/api/auth/login', { username: process.env.APP_USERNAME, password: process.env.APP_PASSWORD })
    headers['X-Invoice-Session'] = (await login.json()).token
    const create = await post('/api/invoices/generate', input)
    assert.equal(create.status, 200)
    const original = await create.json()
    const draft = await core.readInvoiceDraft(original.invoice.invoiceKey)
    core.updateItem(item.Item_Code, { ...item, Gross_Rate: '25', Bottles_Per_Bag: '75' })
    core.updateBuyer(buyer.Buyer_Code, { ...buyer, Buyer_Name: 'Changed name', City_State_Pin: 'New address' })
    const edit = { ...input, vehicleNumber: 'MH01TEST02', editRevision: draft.editRevision, editInvoiceKey: draft.invoiceKey }
    const response = await post('/api/invoices/generate', edit)
    assert.equal(response.status, 200)
    const saved = await response.json()
    assert.equal(saved.invoice.total, original.invoice.total)
    assert.equal(saved.invoice.buyer.Buyer_Name, buyer.Buyer_Name)
    assert.equal(saved.invoice.buyer.City_State_Pin, buyer.City_State_Pin)
    assert.deepEqual(saved.invoice.lines.map(l => [l.grossRate, l.quantity]), [[10, 100]])
    for (const file of Object.values(saved.files)) assert.equal((await fetch(base + file, { headers })).status, 200)
    assert.equal((await post('/api/invoices/generate', edit)).status, 409)
    const withNewLine = await core.buildInvoicePayload({ ...edit, editRevision: undefined, lineItems: [
      { itemCode: 'I001', bags: '2', savedLineIndex: 0 }, { itemCode: 'I001', bags: '1', savedLineIndex: null },
    ] })
    assert.deepEqual(withNewLine.lines.map(l => [l.grossRate, l.quantity]), [[10, 200], [25, 75]])
  } finally {
    core.updateItem(item.Item_Code, item)
    core.updateBuyer(buyer.Buyer_Code, buyer)
    await new Promise(resolve => server.close(resolve))
  }
})

it('exits before advertising readiness when database initialization fails', () => {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'invoice-startup-failure-'))
  try {
    fs.mkdirSync(path.join(runtime, 'data'))
    fs.writeFileSync(path.join(runtime, 'data', 'invoice-app.sqlite'), 'invalid fixture')
    const child = spawnSync(process.execPath, ['server/index.js'], {
      env: { ...process.env, INVOICE_RUNTIME_DIR: runtime, HOST: '127.0.0.1', PORT: '0' },
      encoding: 'utf8', timeout: 15000,
    })
    assert.ifError(child.error)
    assert.notEqual(child.status, 0)
    assert.doesNotMatch(child.stdout, /Invoice server running/)
    assert.match(child.stderr, /database/i)
  } finally { fs.rmSync(runtime, { recursive: true, force: true }) }
})

it('retains legacy amounts and recorded quantities with no pack data', async () => {
  const { invoice } = await core.generateAndSaveInvoice(input)
  const db = new DatabaseSync(dbPath)
  try {
    db.prepare('UPDATE invoice_lines SET bags=0,bottles_per_bag=0 WHERE invoice_number=?').run(invoice.invoiceNumber)
    db.prepare('UPDATE invoices SET cgst=0,sgst=0,taxable_after_gst=taxable_value,total=amount WHERE invoice_key=?').run(invoice.invoiceKey)
    const draft = await core.readInvoiceDraft(invoice.invoiceKey)
    const request = { ...draft, editInvoiceKey: draft.invoiceKey, vehicleNumber: 'MH01TEST03' }
    const { invoice: edited } = await core.generateAndSaveInvoice(request)
    assert.equal(edited.lines[0].quantity, invoice.quantity)
    assert.equal(edited.lines[0].bags, 0)
    assert.equal(edited.total, invoice.amount)
    assert.equal(edited.cgst, 0)
    await assert.rejects(core.buildInvoicePayload({ ...request, editRevision: undefined, lineItems: input.lineItems }), /pack size is unknown/)
  } finally { db.close() }
})

it('restores staged files and numbering if latest-invoice deletion fails halfway', async () => {
  const { invoice } = await core.generateAndSaveInvoice(input)
  const targets = core.buildInvoiceFileTargets(invoice.invoiceDate, invoice.invoiceKey)
  const original = fs.readFileSync(targets.excel.absolutePath)
  const rename = fs.renameSync
  fs.renameSync = (from, to) => {
    if (from === targets.pdf.absolutePath) throw new Error('Simulated file in use')
    return rename(from, to)
  }
  try { await assert.rejects(core.deleteInvoiceHistory(invoice.invoiceKey), /file in use/) }
  finally { fs.renameSync = rename }
  assert.deepEqual(fs.readFileSync(targets.excel.absolutePath), original)
  assert.ok(fs.existsSync(targets.pdf.absolutePath))
  assert.equal((await core.readInvoiceDraft(invoice.invoiceKey)).invoiceNumber, invoice.invoiceNumber)
  assert.notEqual((await core.buildInvoicePayload(input)).invoiceNumber, invoice.invoiceNumber)
  await core.deleteInvoiceHistory(invoice.invoiceKey)
  assert.equal((await core.buildInvoicePayload(input)).invoiceNumber, invoice.invoiceNumber)
})

it('replays deletion journals after interruption before and after commit', async () => {
  const { invoice } = await core.generateAndSaveInvoice(input)
  const targets = core.buildInvoiceFileTargets(invoice.invoiceDate, invoice.invoiceKey)
  const paths = Object.values(targets).map(t => t.absolutePath)
  const db = new DatabaseSync(dbPath)
  try {
    for (const commit of [false, true]) {
      const journal = prepareDeletion(paths)
      db.exec('BEGIN IMMEDIATE')
      publishFiles(journal, db)
      db.exec(commit ? 'COMMIT' : 'ROLLBACK')
      recoverPublications(db)
      recoverPublications(db)
      for (const file of paths) assert.equal(fs.existsSync(file), !commit)
      assert.equal(fs.existsSync(journal.directory), false)
    }
  } finally { db.close() }
  await core.deleteInvoiceHistory(invoice.invoiceKey)
})

it('repairs an issued zero-rate workbook once, preserving its original tax treatment', async () => {
  const item = core.createItem({ Item_Code: 'ZERO', Description: 'Fully taxable', HSN_Code: '7010',
    Gross_Rate: 10, Non_Taxable_Rate: 0, Bottles_Per_Bag: 10 })
  const { invoice } = await core.generateAndSaveInvoice({ ...input, lineItems: [{ itemCode: item.Item_Code, bags: '1' }] })
  const db = new DatabaseSync(dbPath)
  const file = core.buildInvoiceFileTargets(invoice.invoiceDate, invoice.invoiceKey).excel.absolutePath
  try {
    db.prepare('UPDATE invoices SET cgst=0,sgst=0,taxable_after_gst=taxable_value,total=amount WHERE invoice_key=?').run(invoice.invoiceKey)
    const zip = await JSZip.loadAsync(fs.readFileSync(file))
    const sheet = 'xl/worksheets/sheet1.xml'
    const good = await zip.file(sheet).async('string')
    const old = good.replace('IF(ISNUMBER(E13),ROUND(E13-G13,2),&quot;&quot;)',
      'IF(OR(NOT(ISNUMBER(E13)),NOT(ISNUMBER(G13)),G13=0),&quot;&quot;,E13-G13)')
      .replace('IF(COUNT(D13,I13)=2,ROUND(D13*I13,2),&quot;&quot;)', 'IF(OR(NOT(ISNUMBER(D13)),NOT(ISNUMBER(I13))),&quot;&quot;,D13*I13)')
      .replace(/(<c r="F14"[^>]*>)<f>[^<]*<\/f>/, '$1<f t="shared" ref="F14:F20" si="0">IF(D14*E14=0,&quot;&quot;,D14*E14)</f>')
      .replace(/(<c r="F15"[^>]*>)<f>[^<]*<\/f>/, '$1<f t="shared" si="0"/>')
    assert.match(old, /ref="F14:F20"/)
    zip.file(sheet, old)
    fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
    assert.equal(await repairArchivedExcel(db), 1)
    const repaired = fs.readFileSync(file)
    assert.equal(await repairArchivedExcel(db), 0)
    assert.deepEqual(fs.readFileSync(file), repaired)
    const updated = await JSZip.loadAsync(repaired)
    for (const [name, part] of Object.entries(zip.files)) {
      if (!part.dir && name !== sheet) assert.deepEqual(await updated.file(name).async('nodebuffer'), await part.async('nodebuffer'))
    }
    const xml = await updated.file(sheet).async('string')
    assert.doesNotMatch(xml, /<f t="shared" si="0"/)
    assert.match(xml, /<c r="I13"[^>]*><f>IF\(ISNUMBER\(E13\),ROUND\(E13-G13,2\),""\)<\/f><v>10<\/v>/)
    assert.match(xml, /<c r="J24"[^>]*><v>0<\/v>/)
    assert.match(xml, /<c r="J28"[^>]*><f>[^<]+<\/f><v>100<\/v>/)
  } finally {
    db.close()
    await core.deleteInvoiceHistory(invoice.invoiceKey)
    core.deleteItem(item.Item_Code)
  }
})
