import ExcelJS from 'exceljs'
import { templatePath } from './config.js'
import { formatDate, sanitizeLine } from './invoice-formatting.js'
import { calculateInvoiceTotals, roundCurrency } from './invoice-rules.js'
import { gstComponent } from '../src/invoice-money.js'

async function generateExcelInvoice(invoice, outputPath) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(templatePath)
  const sheet = workbook.getWorksheet('Temp') || workbook.worksheets[0]

  sheet.getCell('J2').value = safeExcelText(invoice.invoiceNumber)
  sheet.getCell('J3').value = safeExcelText(formatDate(invoice.invoiceDate))
  sheet.getCell('J4').value = safeExcelText(invoice.vehicleNumber)

  sheet.getCell('A7').value = safeExcelText(invoice.buyer.Buyer_Name)
  sheet.getCell('A8').value = safeExcelText(invoice.buyer.Address_Line1)
  sheet.getCell('A9').value = safeExcelText(invoice.buyer.Address_Line2)
  sheet.getCell('A10').value = safeExcelText([invoice.buyer.Address_Line3, invoice.buyer.City_State_Pin].filter(Boolean).join(', '))
  sheet.getCell('A11').value = safeExcelText(`GSTIN: ${invoice.buyer.GSTIN}`)

  sheet.getCell('I7').value = safeExcelText(invoice.buyer.Ship_To_Name || 'SAME As TO')
  sheet.getCell('I8').value = safeExcelText(invoice.buyer.Ship_To_Address || 'SAME As TO')
  sheet.getCell('I9').value = ''
  sheet.getCell('I10').value = ''
  sheet.getCell('I11').value = ''

  const firstRow = 13
  const lastTemplateRow = 20

  for (let row = firstRow; row <= lastTemplateRow; row += 1) {
    for (const column of ['A', 'B', 'C', 'D', 'E', 'G']) sheet.getCell(`${column}${row}`).value = null
    writeLineFormulas(sheet, row)
  }

  const lines = invoice.lines || []
  lines.forEach((line, index) => {
    const row = firstRow + index
    const quantity = Number(line.quantity || 0)
    const grossRate = Number(line.grossRate || 0)
    const nonTaxableRate = Number(line.nonTaxableRate || 0)
    const amount = Number(line.amount ?? roundCurrency(quantity * grossRate))
    const nonTaxableValue = Number(line.nonTaxableValue ?? roundCurrency(quantity * nonTaxableRate))
    const taxableRate = Number(line.taxableRate ?? roundCurrency(grossRate - nonTaxableRate))
    const taxableValue = Number(line.taxableValue ?? roundCurrency(quantity * taxableRate))

    sheet.getCell(`A${row}`).value = index + 1
    sheet.getCell(`B${row}`).value = safeExcelText(line.item?.Description || '')
    sheet.getCell(`C${row}`).value = safeExcelText(line.item?.HSN_Code || '')
    sheet.getCell(`D${row}`).value = quantity
    sheet.getCell(`E${row}`).value = grossRate
    sheet.getCell(`G${row}`).value = nonTaxableRate
    writeLineFormulas(sheet, row, { amount, nonTaxableValue, taxableRate, taxableValue })
  })

  const computedTotals = calculateInvoiceTotals(lines)
  const totals = {
    quantity: Number(invoice.totals?.quantity ?? invoice.quantity ?? computedTotals.quantity),
    amount: Number(invoice.totals?.amount ?? invoice.amount ?? computedTotals.amount),
    nonTaxableValue: Number(invoice.totals?.nonTaxableValue ?? invoice.nonTaxableValue ?? computedTotals.nonTaxableValue),
    taxableValue: Number(invoice.totals?.taxableValue ?? invoice.taxableValue ?? computedTotals.taxableValue),
    cgst: Number(invoice.totals?.cgst ?? invoice.cgst ?? computedTotals.cgst),
    sgst: Number(invoice.totals?.sgst ?? invoice.sgst ?? computedTotals.sgst),
    taxableAfterGst: Number(invoice.totals?.taxableAfterGst ?? invoice.taxableAfterGst ?? computedTotals.taxableAfterGst),
    total: Number(invoice.totals?.total ?? invoice.total ?? computedTotals.total),
  }

  for (const [address, formula, result, calculated] of excelSummaryCells(totals, computedTotals)) {
    sheet.getCell(address).value = Math.abs(result - calculated) < 1e-8 ? { formula, result } : result
  }

  sheet.pageSetup = {
    paperSize: 9,
    orientation: 'portrait',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 1,
    printArea: 'A1:J36',
  }

  applyCurrencyFormatting(sheet, [
    'D21',
    'H21',
    'J21',
    'J23',
    'J24',
    'J25',
    'J26',
    'J27',
    'J28',
  ])

  for (let row = firstRow; row <= lastTemplateRow; row += 1) {
    applyCurrencyFormatting(sheet, [`E${row}`, `F${row}`, `G${row}`, `H${row}`, `I${row}`, `J${row}`])
  }

  workbook.calcProperties.fullCalcOnLoad = true
  workbook.calcProperties.forceFullCalc = true

  await workbook.xlsx.writeFile(outputPath)
}

export function excelSummaryCells(totals, computedTotals) {
  return [
    ['D21', 'SUM(D13:D20)', totals.quantity, computedTotals.quantity],
    ['H21', 'ROUND(SUM(H13:H20),2)', totals.nonTaxableValue, computedTotals.nonTaxableValue],
    ['J21', 'ROUND(SUM(J13:J20),2)', totals.taxableValue, computedTotals.taxableValue],
    ['J23', 'J21', totals.taxableValue, totals.taxableValue],
    ['J24', 'ROUND(J23*0.09,2)', totals.cgst, gstComponent(totals.taxableValue)],
    ['J25', 'ROUND(J23*0.09,2)', totals.sgst, gstComponent(totals.taxableValue)],
    ['J26', 'ROUND(SUM(J23:J25),2)', totals.taxableAfterGst, roundCurrency(totals.taxableValue + totals.cgst + totals.sgst)],
    ['J27', 'H21', totals.nonTaxableValue, totals.nonTaxableValue],
    ['J28', 'ROUND(J26+J27,2)', totals.total, roundCurrency(totals.taxableAfterGst + totals.nonTaxableValue)],
  ]
}

function writeLineFormulas(sheet, row, values = {}) {
  const quantity = Number(sheet.getCell(`D${row}`).value)
  const gross = Number(sheet.getCell(`E${row}`).value)
  const nonTaxable = Number(sheet.getCell(`G${row}`).value)
  for (const [column, formula, result, calculated] of excelLineCells(row, quantity, gross, nonTaxable, values)) {
    // Imported invoices can contain explicitly recorded amounts or rates.
    sheet.getCell(`${column}${row}`).value = result !== undefined && Math.abs(result - roundCurrency(calculated)) >= 1e-8
      ? result : { formula, result: result ?? '' }
  }
}

export function excelLineCells(row, quantity, gross, nonTaxable, values) {
  const d = `D${row}`, e = `E${row}`, g = `G${row}`, i = `I${row}`
  return [
    ['F', `IF(COUNT(${d},${e})=2,ROUND(${d}*${e},2),"")`, values.amount, quantity * gross],
    ['H', `IF(COUNT(${d},${g})=2,ROUND(${d}*${g},2),"")`, values.nonTaxableValue, quantity * nonTaxable],
    ['I', taxableRateFormula(row), values.taxableRate, gross - nonTaxable],
    ['J', `IF(COUNT(${d},${i})=2,ROUND(${d}*${i},2),"")`, values.taxableValue, quantity * values.taxableRate],
  ]
}

function taxableRateFormula(row) {
  return `IF(ISNUMBER(E${row}),ROUND(E${row}-G${row},2),"")`
}

function applyCurrencyFormatting(sheet, cells) {
  cells.forEach((address) => {
    sheet.getCell(address).numFmt = '#,##0.00'
  })
}

function safeExcelText(value) {
  const text = sanitizeLine(value)
  return /^[=+\-@]/.test(text) ? `'${text}` : text
}

export { generateExcelInvoice, safeExcelText }
