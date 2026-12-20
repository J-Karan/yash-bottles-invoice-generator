import { invalidateAdminForApp } from './admin-session.js'
import { appPassword, appUsername } from './config.js'
import { safeEqual } from './secret-utils.js'
import crypto from 'node:crypto'

const sessionTtlMs = 1000 * 60 * 60 * 12
const cleanupIntervalMs = 1000 * 60 * 15
const appSessions = new Map()
let lastCleanupAt = 0

function createAppSession() {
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
  appSessions.set(token, Date.now() + sessionTtlMs)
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

  const expiry = appSessions.get(token)
  if (!expiry || expiry < Date.now()) {
    invalidateAppSession(token)
    res.status(401).json({ error: 'Session expired. Log in again.' })
    return
  }

  appSessions.set(token, Date.now() + sessionTtlMs)
  req.appSessionToken = token
  next()
}

function pruneExpiredAppSessions(now = Date.now()) {
  if (now - lastCleanupAt < cleanupIntervalMs) {
    return
  }

  for (const [token, expiry] of appSessions.entries()) {
    if (expiry < now) {
      invalidateAppSession(token)
    }
  }
  lastCleanupAt = now
}

function getAppSessionCount() {
  return appSessions.size
}

function credentialsMatch(username, password) {
  // Compare both unconditionally so a wrong username cannot be confirmed by timing.
  const userOk = safeEqual(username, appUsername)
  const passOk = safeEqual(password, appPassword)
  return userOk && passOk
}

export {
  createAppSession,
  credentialsMatch,
  extractAppSessionToken,
  getAppSessionCount,
  invalidateAppSession,
  pruneExpiredAppSessions,
  requireAppSession,
}
