import { existsSync } from 'node:fs'
import path from 'node:path'

const __filename = import.meta.filename
const __dirname = import.meta.dirname
const rootDir = path.resolve(__dirname, '..')

if (process.env.NODE_TEST_CONTEXT && !process.env.INVOICE_TEST_RUNTIME) {
  throw new Error('Database tests must run through npm test with an isolated test runtime.')
}
const runtimeDir = process.env.INVOICE_RUNTIME_DIR ? path.resolve(process.env.INVOICE_RUNTIME_DIR) : rootDir
if (process.env.INVOICE_TEST_RUNTIME && runtimeDir === rootDir) {
  throw new Error('Test runtime must be separate from the application directory.')
}
const generatedDir = path.join(runtimeDir, 'generated')
const generatedExcelDir = path.join(generatedDir, 'excel')
const generatedPdfDir = path.join(generatedDir, 'pdf')
const dataDir = path.join(runtimeDir, 'data')
const mastersDir = path.join(dataDir, 'masters')
const templatesDir = path.join(dataDir, 'templates')
const dbPath = path.join(dataDir, 'invoice-app.sqlite')
const distDir = path.join(rootDir, 'dist')
const templatePath = resolvePath([
  path.join(templatesDir, 'Invoice Temp.xlsx'),
  path.join(rootDir, 'data', 'templates', 'Invoice Temp.xlsx'),
  path.join(rootDir, 'Invoice Temp.xlsx'),
])
const buyersPath = resolvePath([
  path.join(mastersDir, 'Buyers_Master.csv'),
  path.join(rootDir, 'Buyers_Master.csv'),
])
const itemsPath = resolvePath([
  path.join(mastersDir, 'Items_Master.csv'),
  path.join(rootDir, 'Items_Master.csv'),
])

const port = Number(process.env.PORT || 5000)
const host = process.env.HOST || '127.0.0.1'
const tlsCertFile = process.env.TLS_CERT_FILE
const tlsKeyFile = process.env.TLS_KEY_FILE
if (Boolean(tlsCertFile) !== Boolean(tlsKeyFile)) {
  throw new Error('Set TLS_CERT_FILE and TLS_KEY_FILE together.')
}
if (!tlsCertFile && !['127.0.0.1', '::1', 'localhost'].includes(host)) {
  throw new Error('Network listeners require TLS_CERT_FILE and TLS_KEY_FILE.')
}
const appUsername = String(process.env.APP_USERNAME || 'jkaran').trim()
const appPassword = requiredSecret('APP_PASSWORD')
const readonlyUsername = String(process.env.READONLY_USERNAME || '').trim()
const readonlyPassword = String(process.env.READONLY_PASSWORD || '').trim()
if (Boolean(readonlyUsername) !== Boolean(readonlyPassword)) {
  throw new Error('Set READONLY_USERNAME and READONLY_PASSWORD together.')
}
if (readonlyUsername && readonlyUsername === appUsername) {
  throw new Error('READONLY_USERNAME must differ from APP_USERNAME.')
}
const adminPassword = requiredSecret('ADMIN_PASSWORD')
const paymentPassword = requiredSecret('PAYMENT_PASSWORD')
const invoiceServiceFee = Number(process.env.INVOICE_SERVICE_FEE || 120)
const maxLineItems = 8

function requiredSecret(name) {
  const value = String(process.env[name] || '').trim()
  if (!value) {
    throw new Error(`${name} must be set before starting the invoice server.`)
  }
  return value
}

function resolvePath(candidates) {
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return candidates[0]
}

export {
  __filename,
  __dirname,
  rootDir,
  generatedDir,
  generatedExcelDir,
  generatedPdfDir,
  dataDir,
  mastersDir,
  templatesDir,
  dbPath,
  distDir,
  templatePath,
  buyersPath,
  itemsPath,
  port,
  host,
  tlsCertFile,
  tlsKeyFile,
  appUsername,
  appPassword,
  readonlyUsername,
  readonlyPassword,
  adminPassword,
  paymentPassword,
  invoiceServiceFee,
  maxLineItems,
}
