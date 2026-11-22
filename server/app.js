import cors from 'cors'
import express from 'express'
import fs from 'fs/promises'
import fsSync from 'fs'
import path from 'path'
import { createAdminSession, extractBearerToken, invalidateAdminSession, requireAdmin } from './admin-session.js'
import {
  createAppSession,
  credentialsMatch,
  extractAppSessionToken,
  invalidateAppSession,
  requireAppSession,
} from './app-session.js'
import { adminPassword, distDir, generatedExcelDir, generatedPdfDir } from './config.js'
import { buildEwayBulkJson, readEwayReadiness } from './eway-core.js'
import { createRateLimiter } from './rate-limit.js'
import { safeEqual } from './secret-utils.js'
import {
  buildInvoiceFileTargets,
  checkDatabaseHealth,
  createBuyer,
  createItem,
  dbReady,
  deleteBuyer,
  deleteInvoiceHistory,
  deleteItem,
  generateAndSaveInvoice,
  markUnpaidInvoicesPaid,
  readBuyers,
  readInvoiceDraft,
  readInvoiceHistory,
  readItems,
  readPaymentSummary,
  updateBuyer,
  updateItem,
} from './invoice-core.js'
import {
  normalizeCodeField,
  normalizeInvoiceKey,
  sanitizeHeaderFilenameBase,
} from './input-validation.js'
import { readInvoiceHistoryCount } from './invoice-repository.js'

const app = express()
const allowedCorsOrigins = new Set(
  (process.env.CORS_ORIGIN || 'https://invoice.yashbottles.in,http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
)
const adminLoginLimiter = createRateLimiter({
  windowMs: 1000 * 60 * 15,
  maxAttempts: 8,
  message: 'Too many admin login attempts. Try again later.',
})
const paymentLimiter = createRateLimiter({
  windowMs: 1000 * 60 * 15,
  maxAttempts: 5,
  message: 'Too many payment password attempts. Try again later.',
})
const appLoginLimiter = createRateLimiter({
  windowMs: 1000 * 60 * 15,
  maxAttempts: 10,
  message: 'Too many login attempts. Try again later.',
})

app.disable('x-powered-by')
app.set('trust proxy', 'loopback')
app.use(securityHeaders)
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedCorsOrigins.has(origin)) {
      callback(null, true)
      return
    }

    callback(null, false)
  },
}))
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || '32kb', strict: true }))
app.use(handleJsonBodyError)

function securityHeaders(req, res, next) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https'
  if (isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  const cspDirectives = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "manifest-src 'self'",
  ]
  if (isHttps) {
    cspDirectives.push('upgrade-insecure-requests')
  }
  res.setHeader('Content-Security-Policy', cspDirectives.join('; '))
  next()
}

app.get('/api/health', async (_req, res) => {
  res.set('Cache-Control', 'no-store')
  try {
    await dbReady
    checkDatabaseHealth()
    res.json({ ok: true, storage: 'sqlite' })
  } catch {
    res.status(503).json({ ok: false, storage: 'sqlite' })
  }
})

app.post('/api/auth/login', appLoginLimiter, async (req, res) => {
  try {
    await dbReady
    const username = String(req.body?.username || '').trim()
    const password = String(req.body?.password || '')
    if (!credentialsMatch(username, password)) {
      res.status(401).json({ error: 'Invalid username or password.' })
      return
    }

    const previousToken = extractAppSessionToken(req)
    if (previousToken) {
      invalidateAppSession(previousToken)
    }

    appLoginLimiter.reset(req)
    const token = createAppSession()
    res.json({ token, username })
  } catch (error) {
    sendErrorResponse(res, error)
  }
})

app.get('/api/auth/session', requireAppSession, (_req, res) => {
  res.json({ ok: true })
})

app.post('/api/auth/logout', requireAppSession, (req, res) => {
  invalidateAppSession(extractAppSessionToken(req))
  res.json({ ok: true })
})

app.use('/downloads/excel', requireAppSession, express.static(generatedExcelDir))
app.use('/downloads/pdf', requireAppSession, express.static(generatedPdfDir))
app.use('/api', requireAppSession)

app.get('/api/masters', async (_req, res) => {
  try {
    await dbReady
    const [buyers, items] = await Promise.all([readBuyers(), readItems()])
    res.json({
      buyers,
      items,
    })
  } catch (error) {
    sendErrorResponse(res, error)
  }
})

app.post('/api/admin/login', adminLoginLimiter, async (req, res) => {
  try {
    await dbReady
    const password = String(req.body?.password || '')
    if (!safeEqual(password, adminPassword)) {
      res.status(401).json({ error: 'Invalid admin password.' })
      return
    }

    const previousAdminToken = extractBearerToken(req)
    if (previousAdminToken) {
      invalidateAdminSession(previousAdminToken)
    }

    adminLoginLimiter.reset(req)
    const token = createAdminSession()
    res.json({ token })
  } catch (error) {
    sendErrorResponse(res, error)
  }
})

app.get('/api/admin/session', requireAdmin, (_req, res) => {
  res.json({ ok: true })
})

app.post('/api/admin/logout', requireAdmin, (req, res) => {
  const token = extractBearerToken(req)
  invalidateAdminSession(token)
  res.json({ ok: true })
})

app.get('/api/buyers', requireAdmin, async (_req, res) => {
  try {
    await dbReady
    res.json({ buyers: await readBuyers() })
  } catch (error) {
    sendErrorResponse(res, error)
  }
})

app.post('/api/buyers', requireAdmin, async (req, res) => {
  try {
    await dbReady
    const buyer = createBuyer(req.body)
    res.status(201).json({ buyer })
  } catch (error) {
    sendErrorResponse(res, error, 400)
  }
})

app.put('/api/buyers/:buyerCode', requireAdmin, async (req, res) => {
  try {
    await dbReady
    const buyerCode = normalizeCodeField(req.params.buyerCode, 'Buyer code', { required: true })
    const buyer = updateBuyer(buyerCode, req.body)
    res.json({ buyer })
  } catch (error) {
    sendErrorResponse(res, error, 400)
  }
})

app.delete('/api/buyers/:buyerCode', requireAdmin, async (req, res) => {
  try {
    await dbReady
    const buyerCode = normalizeCodeField(req.params.buyerCode, 'Buyer code', { required: true })
    deleteBuyer(buyerCode)
    res.json({ ok: true })
  } catch (error) {
    sendErrorResponse(res, error, 400)
  }
})

app.get('/api/items', requireAdmin, async (_req, res) => {
  try {
    await dbReady
    res.json({ items: await readItems() })
  } catch (error) {
    sendErrorResponse(res, error)
  }
})

app.get('/api/invoices/history', async (req, res) => {
  try {
    await dbReady
    const requestedLimit = Number(req.query?.limit || 200)
    const limit = Number.isFinite(requestedLimit) ? Math.min(1000, Math.max(1, Math.floor(requestedLimit))) : 200
    const requestedOffset = Number(req.query?.offset || 0)
    const offset = Number.isFinite(requestedOffset) ? Math.max(0, Math.floor(requestedOffset)) : 0
    const search = String(req.query?.search || '').trim().slice(0, 200)
    const invoices = await readInvoiceHistory(limit, { offset, search })
    const withFiles = await Promise.all(invoices.map(async (invoice) => {
      const fileTargets = buildInvoiceFileTargets(invoice.invoiceDate, invoice.invoiceKey)
      const excelPath = fileTargets.excel.absolutePath
      const pdfPath = fileTargets.pdf.absolutePath
      const [excelAvailable, pdfAvailable] = await Promise.all([
        fs.access(excelPath).then(() => true, () => false),
        fs.access(pdfPath).then(() => true, () => false),
      ])

      return {
        ...invoice,
        excelAvailable,
        pdfAvailable,
        files: {
          excel: excelAvailable ? `/downloads/excel/${fileTargets.excel.relativeUrlPath}` : '',
          pdf: pdfAvailable ? `/downloads/pdf/${fileTargets.pdf.relativeUrlPath}` : '',
        },
      }
    }))

    res.json({ invoices: withFiles, paymentSummary: await readPaymentSummary(),
      pagination: { limit, offset, total: readInvoiceHistoryCount(search) } })
  } catch (error) {
    sendErrorResponse(res, error)
  }
})

app.get('/api/invoices/:invoiceKey', async (req, res) => {
  try {
    await dbReady
    const invoiceKey = normalizeInvoiceKey(req.params.invoiceKey)
    res.json({ invoice: await readInvoiceDraft(invoiceKey) })
  } catch (error) {
    sendErrorResponse(res, error, 404)
  }
})

app.delete('/api/invoices/:invoiceKey', async (req, res) => {
  try {
    await dbReady
    const invoiceKey = normalizeInvoiceKey(req.params.invoiceKey)
    const result = await deleteInvoiceHistory(invoiceKey)
    res.json(result)
  } catch (error) {
    sendErrorResponse(res, error)
  }
})

app.post('/api/invoices/mark-paid', paymentLimiter, async (req, res) => {
  try {
    await dbReady
    const result = await markUnpaidInvoicesPaid(req.body?.password)
    paymentLimiter.reset(req)
    res.json(result)
  } catch (error) {
    sendErrorResponse(res, error)
  }
})

app.get('/api/eway/readiness', async (_req, res) => {
  try {
    await dbReady
    res.json(readEwayReadiness())
  } catch (error) {
    sendErrorResponse(res, error)
  }
})

app.get('/api/eway/invoices/:invoiceKey/bulk-json', async (req, res) => {
  try {
    await dbReady
    const invoiceKey = normalizeInvoiceKey(req.params.invoiceKey)
    let distanceKm = undefined
    if (req.query?.distanceKm !== undefined && req.query?.distanceKm !== '') {
      const parsedDist = Number(req.query.distanceKm)
      if (!Number.isFinite(parsedDist) || parsedDist < 1 || parsedDist > 4000) {
        res.status(400).json({ error: 'Distance must be between 1 and 4000 km.' })
        return
      }
      distanceKm = Math.round(parsedDist)
    }

    const payload = buildEwayBulkJson(invoiceKey, {
      distanceKm,
    })
    const filename = `${sanitizeHeaderFilenameBase(invoiceKey, 'invoice')}-eway.json`

    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
    res.send(JSON.stringify(payload, null, 2))
  } catch (error) {
    sendErrorResponse(res, error)
  }
})

app.post('/api/items', requireAdmin, async (req, res) => {
  try {
    await dbReady
    const item = createItem(req.body)
    res.status(201).json({ item })
  } catch (error) {
    sendErrorResponse(res, error, 400)
  }
})

app.put('/api/items/:itemCode', requireAdmin, async (req, res) => {
  try {
    await dbReady
    const itemCode = normalizeCodeField(req.params.itemCode, 'Item code', { required: true })
    const item = updateItem(itemCode, req.body)
    res.json({ item })
  } catch (error) {
    sendErrorResponse(res, error, 400)
  }
})

app.delete('/api/items/:itemCode', requireAdmin, async (req, res) => {
  try {
    await dbReady
    const itemCode = normalizeCodeField(req.params.itemCode, 'Item code', { required: true })
    deleteItem(itemCode)
    res.json({ ok: true })
  } catch (error) {
    sendErrorResponse(res, error, 400)
  }
})

app.post('/api/invoices/generate', async (req, res) => {
  try {
    await dbReady
    res.json(await generateAndSaveInvoice(req.body))
  } catch (error) {
    sendErrorResponse(res, error, 400)
  }
})

if (fsSync.existsSync(distDir)) {
  app.use(express.static(distDir))

  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/downloads')) {
      next()
      return
    }

    res.sendFile(path.join(distDir, 'index.html'))
  })
}

app.use(handleUnexpectedError)

function sendErrorResponse(res, error, defaultStatusCode = 500) {
  if (res.headersSent) {
    return
  }

  const statusCode = error.statusCode && error.statusCode < 500 ? error.statusCode : defaultStatusCode
  const message = statusCode >= 500 ? 'Unexpected server error.' : error.message
  const payload = { error: message }
  if (statusCode < 500 && error.details) {
    payload.details = error.details
  }
  res.status(statusCode).json(payload)
}

function handleJsonBodyError(error, _req, res, next) {
  if (error?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Request body must be valid JSON.' })
    return
  }

  if (error?.type === 'entity.too.large') {
    res.status(413).json({ error: 'Request body is too large.' })
    return
  }

  next(error)
}

function handleUnexpectedError(error, _req, res, next) {
  if (res.headersSent) {
    next(error)
    return
  }

  const statusCode = error.statusCode && error.statusCode < 500 ? error.statusCode : 500
  res.status(statusCode).json({
    error: statusCode >= 500 ? 'Unexpected server error.' : error.message,
  })
}

export { app }
