import { DatabaseSync } from 'node:sqlite'
import { getBusinessDateString, parseDateOnly } from './date-utils.js'
import { dbPath } from './config.js'
import { normalizeInvoiceKey } from './input-validation.js'

const supplier = {
  gstin: '27BZCPA4008G1ZX',
  name: 'YASH BOTTLES',
  address1: 'Gat No 54/5, Nr Jambhulwadi Lake',
  address2: 'Pune Satara Highway, Jambhulwadi',
  place: 'Pune',
  pincode: 411046,
  stateName: 'MAHARASHTRA',
  stateCode: 27,
}

const stateCodeByGstinPrefix = {
  '01': { stateName: 'JAMMU AND KASHMIR', stateCode: 1 },
  '02': { stateName: 'HIMACHAL PRADESH', stateCode: 2 },
  '03': { stateName: 'PUNJAB', stateCode: 3 },
  '04': { stateName: 'CHANDIGARH', stateCode: 4 },
  '05': { stateName: 'UTTARAKHAND', stateCode: 5 },
  '06': { stateName: 'HARYANA', stateCode: 6 },
  '07': { stateName: 'DELHI', stateCode: 7 },
  '08': { stateName: 'RAJASTHAN', stateCode: 8 },
  '09': { stateName: 'UTTAR PRADESH', stateCode: 9 },
  10: { stateName: 'BIHAR', stateCode: 10 },
  11: { stateName: 'SIKKIM', stateCode: 11 },
  12: { stateName: 'ARUNACHAL PRADESH', stateCode: 12 },
  13: { stateName: 'NAGALAND', stateCode: 13 },
  14: { stateName: 'MANIPUR', stateCode: 14 },
  15: { stateName: 'MIZORAM', stateCode: 15 },
  16: { stateName: 'TRIPURA', stateCode: 16 },
  17: { stateName: 'MEGHALAYA', stateCode: 17 },
  18: { stateName: 'ASSAM', stateCode: 18 },
  19: { stateName: 'WEST BENGAL', stateCode: 19 },
  20: { stateName: 'JHARKHAND', stateCode: 20 },
  21: { stateName: 'ODISHA', stateCode: 21 },
  22: { stateName: 'CHHATTISGARH', stateCode: 22 },
  23: { stateName: 'MADHYA PRADESH', stateCode: 23 },
  24: { stateName: 'GUJARAT', stateCode: 24 },
  25: { stateName: 'DAMAN AND DIU', stateCode: 25 },
  26: { stateName: 'DADRA AND NAGAR HAVELI AND DAMAN AND DIU', stateCode: 26 },
  27: { stateName: 'MAHARASHTRA', stateCode: 27 },
  28: { stateName: 'ANDHRA PRADESH', stateCode: 28 },
  29: { stateName: 'KARNATAKA', stateCode: 29 },
  30: { stateName: 'GOA', stateCode: 30 },
  31: { stateName: 'LAKSHADWEEP', stateCode: 31 },
  32: { stateName: 'KERALA', stateCode: 32 },
  33: { stateName: 'TAMIL NADU', stateCode: 33 },
  34: { stateName: 'PUDUCHERRY', stateCode: 34 },
  35: { stateName: 'ANDAMAN AND NICOBAR ISLANDS', stateCode: 35 },
  36: { stateName: 'TELANGANA', stateCode: 36 },
  37: { stateName: 'ANDHRA PRADESH', stateCode: 37 },
  38: { stateName: 'LADAKH', stateCode: 38 },
  97: { stateName: 'OTHER TERRITORY', stateCode: 97 },
}

const minimumHsnDigits = Number(process.env.EWAY_MIN_HSN_DIGITS || 4)
if (![4, 6].includes(minimumHsnDigits)) throw new Error('EWAY_MIN_HSN_DIGITS must be 4 or 6')
const validBulkHsn = minimumHsnDigits === 6 ? /^(?:\d{6}|\d{8})$/ : /^(?:\d{4}|\d{6}|\d{8})$/

const invoiceQuery = `
  SELECT
    i.invoice_number,
    i.invoice_key,
    i.invoice_date,
    i.vehicle_number,
    i.quantity,
    i.non_taxable_value,
    i.taxable_value,
    i.cgst,
    i.sgst,
    i.total,
    i.buyer_code,
    i.buyer_name_snapshot,
    i.buyer_gstin_snapshot,
    i.ship_to_name_snapshot,
    i.ship_to_address_snapshot,
    i.buyer_address_line1_snapshot AS address_line1,
    i.buyer_address_line2_snapshot AS address_line2,
    i.buyer_address_line3_snapshot AS address_line3,
    i.buyer_city_state_pin_snapshot AS city_state_pin,
    b.ship_to_name,
    b.ship_to_address
  FROM invoices i
  LEFT JOIN buyers b ON b.buyer_code = i.buyer_code
`

const lineQuery = `
  SELECT invoice_number, line_index, item_description_snapshot, hsn_code_snapshot, quantity, taxable_value, non_taxable_value
  FROM invoice_lines
`

let sharedDb = null

function initEwayRepository(database) {
  sharedDb = database
}

function openDb() {
  if (sharedDb) return sharedDb
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('PRAGMA foreign_keys = ON;')
  return db
}

function readEwayReadiness() {
  const db = openDb()
  try {
    const rows = db.prepare(`${invoiceQuery} ORDER BY i.created_at DESC, i.invoice_number DESC`).all()
    const linesByInvoice = new Map()
    for (const line of db.prepare(`${lineQuery} ORDER BY invoice_number, line_index`).iterate()) {
      if (!linesByInvoice.has(line.invoice_number)) linesByInvoice.set(line.invoice_number, [])
      linesByInvoice.get(line.invoice_number).push(line)
    }
    const distanceConfig = readDistanceConfig(db)
    const today = getBusinessDateString()
    const invoices = rows.map(row => buildReadinessEntry(
      row, linesByInvoice.get(row.invoice_number) || [], undefined, distanceConfig, today,
    ))
    const readyCount = invoices.filter((invoice) => invoice.ready).length

    return {
      summary: {
        total: invoices.length,
        ready: readyCount,
        needsInput: invoices.length - readyCount,
      },
      invoices,
    }
  } finally {
    if (db !== sharedDb) {
      db.close()
    }
  }
}

function buildReadinessEntry(row, lines, overrideDistanceKm, distanceConfig, today) {
  const distance = resolveDistanceKm(row, overrideDistanceKm, distanceConfig)
  const destination = deriveDestination(row)
  const missingFields = []
  const warnings = []
  const blockingReasons = []
  if (row.invoice_date) {
    if (!parseDateOnly(row.invoice_date) || row.invoice_date > today) {
      blockingReasons.push('Invoice date is invalid or in the future')
    } else if ((Date.parse(today) - Date.parse(row.invoice_date)) / 86400000 > 180) {
      blockingReasons.push('Invoice is older than 180 days')
    }
  }
  if (!destination.billingStateCode) missingFields.push('billing_state')
  if (!destination.stateCode) missingFields.push('ship_to_state')
  if (lines.some(line => !validBulkHsn.test(sanitize(line.hsn_code_snapshot)))) {
    blockingReasons.push(`A saved invoice line needs a valid HSN of at least ${minimumHsnDigits} digits`)
  }
  const taxable = roundAmount(lines.reduce((sum, line) => sum + line.taxable_value, 0))
  const nonTaxable = roundAmount(lines.reduce((sum, line) => sum + line.non_taxable_value, 0))
  const quantity = lines.reduce((sum, line) => sum + line.quantity, 0)
  if (roundAmount(quantity) !== roundAmount(row.quantity) || taxable !== roundAmount(row.taxable_value)) {
    blockingReasons.push('Saved line quantities or taxable values disagree with the invoice totals')
  }
  if (nonTaxable !== roundAmount(row.non_taxable_value)) {
    blockingReasons.push('Saved non-taxable line values disagree with the invoice Other Amount')
  }
  if (destination.billingStateCode && destination.billingStateCode !== supplier.stateCode) {
    blockingReasons.push('Interstate billing requires an invoice with IGST treatment')
  } else if (roundAmount(taxable * 0.09) !== roundAmount(row.cgst) || roundAmount(taxable * 0.09) !== roundAmount(row.sgst)) {
    blockingReasons.push('Saved GST amounts disagree with the invoice lines')
  }
  if (roundAmount(row.non_taxable_value + taxable + row.cgst + row.sgst) !== roundAmount(row.total)) {
    blockingReasons.push('Saved amounts disagree with the invoice total')
  }

  if (!row.invoice_key) missingFields.push('invoice_key')
  if (!row.invoice_date) missingFields.push('invoice_date')
  if (!row.buyer_gstin_snapshot) missingFields.push('buyer_gstin')
  if (!row.vehicle_number || row.vehicle_number === 'UNKNOWN-LEGACY') missingFields.push('vehicle_number')
  if (!distance.distanceKm) missingFields.push('distance_km')
  if (!destination.pincode) missingFields.push('ship_to_pincode')
  if (!destination.place) missingFields.push('ship_to_place')
  if (!lines.length) missingFields.push('line_items')

  if (distance.source === 'ambiguous-buyer') {
    warnings.push('Buyer has multiple historical distances; enter distance manually.')
  }
  if (destination.source === 'buyer-master-guess') {
    warnings.push('Ship-to place/pincode were inferred from buyer master text.')
  }

  return {
    invoiceNumber: row.invoice_number,
    invoiceKey: row.invoice_key,
    invoiceDate: row.invoice_date,
    buyerCode: row.buyer_code,
    buyerName: row.buyer_name_snapshot,
    buyerGstin: row.buyer_gstin_snapshot || '',
    vehicleNumber: row.vehicle_number || '',
    total: Number(row.total || 0),
    lineCount: lines.length,
    distanceKm: distance.distanceKm,
    distanceSource: distance.source,
    shipToPlace: destination.place,
    shipToPincode: destination.pincode,
    missingFields,
    warnings,
    blockingReasons,
    ready: missingFields.length === 0 && blockingReasons.length === 0,
  }
}

function buildEwayBulkJson(invoiceKey, options = {}) {
  const safeInvoiceKey = normalizeInvoiceKey(invoiceKey)
  const db = openDb()
  try {
    const invoice = db.prepare(`${invoiceQuery} WHERE i.invoice_key = ?`).get(safeInvoiceKey)

    if (!invoice) {
      const error = new Error('Invoice was not found.')
      error.statusCode = 404
      throw error
    }

    const lines = db.prepare(`${lineQuery} WHERE invoice_number = ? ORDER BY line_index`).all(invoice.invoice_number)
    const readiness = buildReadinessEntry(invoice, lines, options.distanceKm, readDistanceConfig(db), getBusinessDateString())
    if (!readiness.ready) {
      const reasons = [...readiness.blockingReasons, ...readiness.missingFields.map(field => `Missing ${field}`)]
      const error = new Error(reasons.join('. '))
      error.statusCode = 400
      error.details = readiness
      throw error
    }

    const destination = deriveDestination(invoice)
    const itemList = buildItemList(lines)
    const billToShipTo = isBillToShipTo(invoice)

    return {
      version: '1.1.1026',
      billLists: [
        {
          userGstin: supplier.gstin,
          supplyType: 'O',
          subSupplyType: 1,
          subSupplyDesc: '',
          docType: 'INV',
          docNo: invoice.invoice_number,
          docDate: formatIndianDate(invoice.invoice_date),
          transType: billToShipTo ? 2 : 1,
          fromGstin: supplier.gstin,
          fromTrdName: supplier.name,
          fromAddr1: supplier.address1,
          fromAddr2: supplier.address2,
          fromPlace: supplier.place,
          fromPincode: supplier.pincode,
          fromStateCode: supplier.stateCode,
          actualFromStateCode: supplier.stateCode,
          toGstin: invoice.buyer_gstin_snapshot,
          toTrdName: invoice.buyer_name_snapshot,
          toAddr1: destination.address1,
          toAddr2: destination.address2,
          toPlace: destination.place,
          toPincode: destination.pincode,
          toStateCode: destination.billingStateCode,
          actualToStateCode: destination.stateCode,
          totalValue: roundAmount(invoice.taxable_value),
          cgstValue: roundAmount(invoice.cgst),
          sgstValue: roundAmount(invoice.sgst),
          igstValue: 0,
          cessValue: 0,
          TotNonAdvolVal: 0,
          OthValue: roundAmount(invoice.non_taxable_value),
          totInvValue: roundAmount(invoice.total),
          transMode: 1,
          transDistance: Number(readiness.distanceKm),
          transporterName: '',
          transporterId: '',
          transDocNo: '',
          transDocDate: '',
          vehicleNo: normalizeVehicleNumber(invoice.vehicle_number),
          vehicleType: 'R',
          mainHsnCode: itemList[0].hsnCode,
          itemList,
        },
      ],
    }
  } finally {
    if (db !== sharedDb) {
      db.close()
    }
  }
}

function buildItemList(lines) {
  return lines.map((line, index) => ({
    itemNo: index + 1,
    productName: normalizeProductName(line.item_description_snapshot),
    productDesc: line.item_description_snapshot,
    hsnCode: sanitize(line.hsn_code_snapshot),
    quantity: line.quantity,
    qtyUnit: 'NOS',
    taxableAmount: roundAmount(line.taxable_value),
    sgstRate: 9,
    cgstRate: 9,
    igstRate: 0,
    cessRate: 0,
    cessNonAdvol: 0,
  }))
}

function readDistanceConfig(db) {
  return {
    invoiceDistanceKm: Object.fromEntries(
      db.prepare('SELECT invoice_key, distance_km FROM eway_invoice_distances').all()
        .map((row) => [row.invoice_key, Number(row.distance_km || 0)]),
    ),
    buyerDistanceKm: Object.fromEntries(
      db.prepare('SELECT buyer_code, distance_km FROM eway_buyer_distances').all()
        .map((row) => [row.buyer_code, Number(row.distance_km || 0)]),
    ),
    ambiguousBuyerDistanceCodes: new Set(
      db.prepare('SELECT buyer_code FROM eway_ambiguous_buyer_distances').all()
        .map((row) => row.buyer_code),
    ),
  }
}

function resolveDistanceKm(invoice, overrideDistanceKm, distanceConfig = {}) {
  const override = Number(overrideDistanceKm)
  if (Number.isFinite(override) && override > 0) {
    return { distanceKm: Math.round(override), source: 'manual-override' }
  }

  const shipToAddress = sanitize(invoice.ship_to_address_snapshot ?? invoice.ship_to_address).toUpperCase()
  if (shipToAddress.includes('MIDC LONAND')) {
    return { distanceKm: 75, source: 'ship-to-default' }
  }

  if (distanceConfig.invoiceDistanceKm?.[invoice.invoice_key]) {
    return { distanceKm: distanceConfig.invoiceDistanceKm[invoice.invoice_key], source: 'historical-invoice' }
  }

  if (distanceConfig.buyerDistanceKm?.[invoice.buyer_code]) {
    return { distanceKm: distanceConfig.buyerDistanceKm[invoice.buyer_code], source: 'buyer-default' }
  }

  if (distanceConfig.ambiguousBuyerDistanceCodes?.has(invoice.buyer_code)) {
    return { distanceKm: 0, source: 'ambiguous-buyer' }
  }

  return { distanceKm: 0, source: 'missing' }
}

function deriveDestination(invoice) {
  const shipToName = sanitize(invoice.ship_to_name_snapshot ?? invoice.ship_to_name)
  const shipToAddress = sanitize(invoice.ship_to_address_snapshot ?? invoice.ship_to_address)
  const hasDistinctShipTo = isBillToShipTo(invoice)

  const sourceText = hasDistinctShipTo
    ? shipToAddress
    : [
        invoice.address_line1,
        invoice.address_line2,
        invoice.address_line3,
        invoice.city_state_pin,
      ].filter(Boolean).join(' ')

  const pincode = extractPincode(sourceText)
  const billingState = stateFromGstin(invoice.buyer_gstin_snapshot)
  // Legacy Waluj delivery snapshots carry the India Post PIN but omit the state.
  const pinState = pincode === 431136 ? stateCodeByGstinPrefix[27] : null
  const stateText = hasDistinctShipTo ? sourceText : invoice.city_state_pin || sourceText
  const addressState = shippingStates.find(state => state.pattern.test(stateText))
  const state = addressState || pinState || (hasDistinctShipTo ? null : billingState)
  const stateConflict = addressState && pinState && addressState.stateCode !== pinState.stateCode
  const place = extractPlace(addressState && addressState.stateCode !== 7 ? sourceText.replace(addressState.pattern, '') : sourceText)

  return {
    address1: sanitize(hasDistinctShipTo ? shipToName : invoice.address_line1) || invoice.buyer_name_snapshot,
    address2: sanitize(hasDistinctShipTo ? shipToAddress : [invoice.address_line2, invoice.address_line3].filter(Boolean).join(' ')),
    place,
    pincode,
    billingStateCode: billingState?.stateCode,
    stateCode: stateConflict ? null : state?.stateCode,
    source: hasDistinctShipTo ? 'ship-to-address' : 'buyer-master-guess',
  }
}

function isBillToShipTo(invoice) {
  const shipToName = sanitize(invoice.ship_to_name_snapshot ?? invoice.ship_to_name).toUpperCase()
  const shipToAddress = sanitize(invoice.ship_to_address_snapshot ?? invoice.ship_to_address)
  if (!shipToAddress || shipToName === 'SAME AS TO') {
    return false
  }

  return true
}

function stateFromGstin(gstin) {
  const prefix = String(gstin || '').slice(0, 2)
  return stateCodeByGstinPrefix[prefix] || null
}

const shippingStates = Object.values(stateCodeByGstinPrefix)
  .filter(state => state.stateCode !== 28)
  .sort((a, b) => b.stateName.length - a.stateName.length)
  .map(state => ({ ...state, pattern: new RegExp(`\\b${state.stateName}\\b`, 'i') }))

function extractPincode(value) {
  const compact = String(value || '').replace(/\s+/g, ' ')
  const match = compact.match(/(\d{3})\s?(\d{3})(?!\d)/)
  return match ? Number(`${match[1]}${match[2]}`) : 0
}

const genericAddressWords = new Set([
  'HIGHWAY', 'ROAD', 'RD', 'LAKE', 'GAT', 'PLOT', 'PHASE', 'SECTOR',
  'NEAR', 'NR', 'OPP', 'OPPOSITE', 'BEHIND', 'BESIDE', 'BLDG', 'BUILDING',
  'FLOOR', 'LANE', 'STREET', 'ST', 'AVENUE', 'AVE', 'NO', 'NUMBER', 'AREA'
])

function extractPlace(value) {
  const source = sanitize(value)
    .replace(/(\d{3})\s?(\d{3})(?!\d)/g, '')
    .replace(/\bMAHARASHTRA\b/gi, '')
    .replace(/[.,-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!source) return ''

  const parts = source.split(/\s+/).filter((part) => /[a-z]/i.test(part))
  if (!parts.length) return ''

  for (let i = parts.length - 1; i >= 0; i--) {
    const word = parts[i]
    if (!genericAddressWords.has(word.toUpperCase())) {
      return word
    }
  }

  return parts.at(-1) || ''
}

function normalizeVehicleNumber(value) {
  return String(value || '').replace(/\s+/g, '').toUpperCase()
}

function normalizeProductName(value) {
  return sanitize(value).split('(')[0].slice(0, 100) || 'GLASS BOTTLES'
}

function formatIndianDate(value) {
  const [year, month, day] = String(value || '').split('-')
  return `${day}/${month}/${year}`
}

function roundAmount(value) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100
}

function sanitize(value) {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

export {
  buildEwayBulkJson,
  initEwayRepository,
  readEwayReadiness,
  stateFromGstin,
}
