import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import JSZip from 'jszip'
import { buildInvoiceFileTargets } from './invoice-artifacts.js'
import { excelLineCells, excelSummaryCells } from './excel-generator.js'
import { calculateInvoiceTotals, roundCurrency } from './invoice-rules.js'

// Older templates blanked the taxable portion when G was zero and summed
// unrounded numbers. Only rewrite an archive if that arithmetic changes an
// issued currency value. All business values come from the invoice snapshot.
function differentCurrency(a, b) {
  return roundCurrency(a) !== roundCurrency(b)
}

function needsRepair(lines, totals) {
  let taxable = 0
  let nonTaxable = 0
  let different = false
  for (const line of lines) {
    const rate = line.nonTaxableRate ? line.grossRate - line.nonTaxableRate : 0
    const tax = line.quantity * rate
    const exempt = line.quantity * line.nonTaxableRate
    different ||= differentCurrency(tax, line.taxableValue) ||
      differentCurrency(exempt, line.nonTaxableValue) ||
      differentCurrency(line.quantity * line.grossRate, line.amount)
    taxable += tax
    nonTaxable += exempt
  }
  return different || differentCurrency(taxable, totals.taxableValue) ||
    differentCurrency(nonTaxable, totals.nonTaxableValue) ||
    differentCurrency(taxable * 0.09, totals.cgst) || differentCurrency(taxable * 0.09, totals.sgst) ||
    differentCurrency(taxable * 1.18 + nonTaxable, totals.total)
}

function replaceFormulaCell(xml, address, formula, value) {
  const pattern = new RegExp(`(<c\\b[^>]*?\\br="${address}"[^>]*?)(?:\\s*/>|>[\\s\\S]*?</c>)`)
  if (!pattern.test(xml)) throw new Error('Missing invoice cell in archived workbook.')
  const expression = formula ? `<f>${formula}</f>` : ''
  const cached = value === undefined ? '' : `<v>${value}</v>`
  const type = value === undefined ? ' t="str"' : ''
  return xml.replace(pattern, (_, attrs) => attrs.replace(/ t="[^"]*"/, '') + type + `>${expression}${cached}</c>`)
}

export async function repairArchivedExcel(db) {
  const invoices = db.prepare(`SELECT invoice_number, invoice_date, invoice_key, quantity,
    non_taxable_value AS nonTaxableValue, taxable_value AS taxableValue, cgst, sgst,
    taxable_after_gst AS taxableAfterGst, total FROM invoices`).all()
  const readLines = db.prepare(`SELECT line_index, quantity, gross_rate AS grossRate,
    non_taxable_rate AS nonTaxableRate, taxable_rate AS taxableRate, amount,
    non_taxable_value AS nonTaxableValue, taxable_value AS taxableValue
    FROM invoice_lines WHERE invoice_number = ? ORDER BY line_index`)
  let repaired = 0
  for (const invoice of invoices) {
    const lines = readLines.all(invoice.invoice_number)
    if (!lines.length || !needsRepair(lines, invoice)) continue
    const file = buildInvoiceFileTargets(invoice.invoice_date, invoice.invoice_key).excel.absolutePath
    let bytes
    try { bytes = await fs.readFile(file) } catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }
    const zip = await JSZip.loadAsync(bytes)
    const sheetPath = 'xl/worksheets/sheet1.xml'
    let sheet = await zip.file(sheetPath).async('string')
    // The old template shares its row-14 formulas with later rows. Replace the
    // entire formula range, including empty rows, so no follower loses its master.
    if (!sheet.includes('NOT(ISNUMBER(G13)),G13=0)') || !sheet.includes('D13*I13)</f>')) continue
    const byIndex = new Map(lines.map(line => [line.line_index, line]))
    for (let index = 1; index <= 8; index++) {
      const row = 12 + index
      const line = byIndex.get(index) || {}
      const cells = excelLineCells(row, line.quantity, line.grossRate, line.nonTaxableRate, line)
      for (const [column, formula, value, calculated] of cells) {
        const useFormula = value === undefined || Math.abs(value - roundCurrency(calculated)) < 1e-8
        sheet = replaceFormulaCell(sheet, column + row, useFormula ? formula : '', value)
      }
    }
    for (const [address, formula, value, calculated] of excelSummaryCells(invoice, calculateInvoiceTotals(lines))) {
      sheet = replaceFormulaCell(sheet, address, Math.abs(value - calculated) < 1e-8 ? formula : '', value)
    }
    zip.file(sheetPath, sheet)
    const temporary = file + '.repair-' + randomUUID()
    try {
      await fs.writeFile(temporary, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), { flush: true })
      await fs.rename(temporary, file)
      repaired++
    } finally {
      await fs.rm(temporary, { force: true })
    }
  }
  return repaired
}
