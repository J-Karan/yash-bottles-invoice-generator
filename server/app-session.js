import { invalidateAdminForApp } from './admin-session.js'
import { appPassword, appUsername, readonlyPassword, readonlyUsername } from './config.js'
import { safeEqual } from './secret-utils.js'
import crypto from 'node:crypto'

const sessionTtlMs = 1000 * 60 * 60 * 12
const cleanupIntervalMs = 1000 * 60 * 15
const appSessions = new Map()
let lastCleanupAt = 0

function createAppSession(role = 'operator') {
  pruneExpiredAppSessions()
  if (appSessions.size >= 5000) {
    let count = 0
    const toEvict = appSessions.size - 4000
    for (const k of appSessions.keys()) {
      if (count++ >= toEvict) break
      invalidateAppSession(k)
    }
  }
  const token = crypto.randomBytes(32).toString('hex')
  const normalizedRole = role === 'readonly' ? 'readonly' : 'operator'
  appSessions.set(token, { role: normalizedRole, expiry: Date.now() + sessionTtlMs })
  return token
}

function extractAppSessionToken(req) {
  const explicitHeader = req.get('x-invoice-session') || ''
  if (explicitHeader) {
    return explicitHeader
  }

  const bearerHeader = req.get('authorization') || ''
  const match = bearerHeader.match(/^Bearer\s+(.+)$/i)
  return match ? match[1] : ''
}

function invalidateAppSession(token) {
  if (!token) {
    return
  }
  if (appSessions.delete(token)) invalidateAdminForApp(token)
}

function requireAppSession(req, res, next) {
  pruneExpiredAppSessions()
  const token = extractAppSessionToken(req)
  if (!token) {
    res.status(401).json({ error: 'Login required.' })
    return
  }

  const session = appSessions.get(token)
  if (!session || session.expiry < Date.now()) {
    invalidateAppSession(token)
    res.status(401).json({ error: 'Session expired. Log in again.' })
    return
  }

  session.expiry = Date.now() + sessionTtlMs
  req.appSessionToken = token
  req.appSessionRole = session.role
  next()
}

function requireWriteSession(req, res, next) {
  if (req.appSessionRole !== 'operator') {
    res.status(403).json({ error: 'Read-only account cannot perform this action.' })
    return
  }
  next()
}

function pruneExpiredAppSessions(now = Date.now()) {
  if (now - lastCleanupAt < cleanupIntervalMs) {
    return
  }

  for (const [token, { expiry }] of appSessions.entries()) {
    if (expiry < now) {
      invalidateAppSession(token)
    }
  }
  lastCleanupAt = now
}

function getAppSessionCount() {
  return appSessions.size
}

function authenticateCredentials(username, password) {
  // Compare both accounts unconditionally so timing does not leak which username matched.
  const operatorUserOk = safeEqual(username, appUsername)
  const operatorPassOk = safeEqual(password, appPassword)
  const readonlyUserOk = readonlyUsername ? safeEqual(username, readonlyUsername) : false
  const readonlyPassOk = readonlyPassword ? safeEqual(password, readonlyPassword) : false
  if (operatorUserOk && operatorPassOk) {
    return 'operator'
  }
  if (readonlyUserOk && readonlyPassOk) {
    return 'readonly'
  }
  return null
}

function credentialsMatch(username, password) {
  return authenticateCredentials(username, password) !== null
}

export {
  authenticateCredentials,
  createAppSession,
  credentialsMatch,
  extractAppSessionToken,
  getAppSessionCount,
  invalidateAppSession,
  pruneExpiredAppSessions,
  requireAppSession,
  requireWriteSession,
}
