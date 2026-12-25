import cors from 'cors'
import express from 'express'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { createAdminSession, extractBearerToken, invalidateAdminSession, requireAdmin } from './admin-session.js'
import {
  authenticateCredentials,
  createAppSession,
  extractAppSessionToken,
  invalidateAppSession,
  requireAppSession,
  requireWriteSession,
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
  // Default strictly to the production origin; opt in to dev origins via CORS_ORIGIN.
  (process.env.CORS_ORIGIN || 'https://invoice.yashbottles.in')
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
  const isHttps = req.secure
  // Express routes case-insensitively, so normalize path before marking responses uncacheable.
  const lowerPath = req.path.toLowerCase()
  if (
    lowerPath === '/api' ||
    lowerPath.startsWith('/api/') ||
    lowerPath === '/downloads' ||
    lowerPath.startsWith('/downloads/')
  ) {
    res.set('Cache-Control', 'no-store')
  }
  if (isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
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
    res.json({ ok: true })
  } catch {
    res.status(503).json({ ok: false })
  }
})

app.post('/api/auth/login', appLoginLimiter, async (req, res) => {
  try {
    await dbReady
    // Reject non-string credentials instead of coercing arrays like ["secret"].
    const rawUsername = req.body?.username
    const rawPassword = req.body?.password
    const username = typeof rawUsername === 'string' ? rawUsername.trim() : ''
    const password = typeof rawPassword === 'string' ? rawPassword : ''
    const role = authenticateCredentials(username, password)
    if (!role) {
      res.status(401).json({ error: 'Invalid username or password.' })
      return
    }

    const previousToken = extractAppSessionToken(req)
    if (previousToken) {
      invalidateAppSession(previousToken)
    }

    appLoginLimiter.reset(req)
    const token = createAppSession(role)
    res.json({ token, username, role })
  } catch (error) {
    sendErrorResponse(res, error)
  }
})

app.get('/api/auth/session', requireAppSession, (req, res) => {
  res.json({ ok: true, role: req.appSessionRole })
})

app.post('/api/auth/logout', requireAppSession, (req, res) => {
  invalidateAppSession(extractAppSessionToken(req))
  res.json({ ok: true })
})

const protectedStaticOptions = {
  index: false,
  setHeaders(res) {
    // Prevent browsers from rendering protected invoice documents inline.
    res.setHeader('Content-Disposition', 'attachment')
  },
}
app.use('/downloads/excel', requireAppSession, express.static(generatedExcelDir, protectedStaticOptions))
app.use('/downloads/pdf', requireAppSession, express.static(generatedPdfDir, protectedStaticOptions))
app.use('/api', requireAppSession, enforceReadonlyAccess)

function enforceReadonlyAccess(req, res, next) {
  if (req.appSessionRole !== 'readonly') {
    next()
    return
  }

  // Default-deny for read-only sessions so new write or admin routes stay blocked automatically.
  const isReadMethod = req.method === 'GET' || req.method === 'HEAD'
  const pathLower = req.path.toLowerCase()
  const allowed = isReadMethod && (
    pathLower === '/masters' ||
    pathLower === '/invoices/history' ||
    /^\/invoices\/\d{1,6}-\d{4}-\d{2}$/.test(pathLower) ||
    pathLower === '/eway/readiness' ||
    /^\/eway\/invoices\/\d{1,6}-\d{4}-\d{2}\/bulk-json$/.test(pathLower)
  )
  if (!allowed) {
    res.status(403).json({ error: 'Read-only account cannot perform this action.' })
    return
  }
  next()
}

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

app.post('/api/admin/login', requireWriteSession, adminLoginLimiter, async (req, res) => {
  try {
    await dbReady
    // Reject non-string passwords so arrays cannot coerce into a match.
    const password = typeof req.body?.password === 'string' ? req.body.password : ''
    if (!safeEqual(password, adminPassword)) {
      res.status(401).json({ error: 'Invalid admin password.' })
      return
    }

    adminLoginLimiter.reset(req)
    const token = createAdminSession(req.appSessionToken)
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

app.delete('/api/invoices/:invoiceKey', requireWriteSession, async (req, res) => {
  try {
    await dbReady
    const invoiceKey = normalizeInvoiceKey(req.params.invoiceKey)
    const result = await deleteInvoiceHistory(invoiceKey, req.body?.editRevision)
    res.json(result)
  } catch (error) {
    sendErrorResponse(res, error)
  }
})

app.post('/api/invoices/mark-paid', requireWriteSession, paymentLimiter, async (req, res) => {
  try {
    await dbReady
    const result = await markUnpaidInvoicesPaid(req.body?.password, req.body?.batchRevision)
    paymentLimiter.reset(req)
    res.json(result)
  } catch (error) {
    sendErrorResponse(res, error)
  }
})

app.get('/api/eway/readiness', async (req, res) => {
  try {
    await dbReady
    const keys = req.query.key
    res.json(readEwayReadiness(typeof keys === 'string' ? [keys] : keys))
  } catch (error) {
    sendErrorResponse(res, error)
  }
})

app.get('/api/eway/invoices/:invoiceKey/bulk-json', async (req, res) => {
  try {
    await dbReady
    const invoiceKey = normalizeInvoiceKey(req.params.invoiceKey)
    const payload = buildEwayBulkJson(invoiceKey, {
      distanceKm: req.query.distanceKm || undefined,
      distanceRevision: req.query.distanceRevision,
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

app.post('/api/invoices/generate', requireWriteSession, async (req, res) => {
  try {
    await dbReady
    if (typeof req.body?.review !== 'string' || (!req.body.editInvoiceKey && !req.body.requestId)) {
      return res.status(409).json({ error: 'Refresh the workspace and review this invoice before saving.' })
    }
    res.json(await generateAndSaveInvoice(req.body))
  } catch (error) {
    sendErrorResponse(res, error, 400)
  }
})

// Unknown API paths get a JSON 404 instead of Express's default HTML error.
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found.' })
})

if (fsSync.existsSync(distDir)) {
  app.use(express.static(distDir))

  // Only the app root is a real client route; anything else is a true 404.
  app.get('/', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'))
  })
}

// Return JSON 404 for all remaining unknown paths and methods (no Express HTML fingerprint).
app.use((_req, res) => {
  res.status(404).json({ error: 'Not found.' })
})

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
