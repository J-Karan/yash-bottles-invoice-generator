import crypto from 'node:crypto'

const sessionTtlMs = 1000 * 60 * 60 * 8
const cleanupIntervalMs = 1000 * 60 * 15
const adminSessions = new Map()
let lastCleanupAt = 0

function invalidateAdminForApp(appToken) {
  for (const [token, session] of adminSessions) {
    if (session.appToken === appToken) adminSessions.delete(token)
  }
}

function createAdminSession(appToken) {
  if (!appToken) throw new Error('App session required')
  invalidateAdminForApp(appToken)
  pruneExpiredAdminSessions()
  if (adminSessions.size >= 5000) {
    let count = 0
    const toEvict = adminSessions.size - 4000
    for (const k of adminSessions.keys()) {
      if (count++ >= toEvict) break
      adminSessions.delete(k)
    }
  }
  const token = crypto.randomBytes(24).toString('hex')
  adminSessions.set(token, { appToken, expiry: Date.now() + sessionTtlMs })
  return token
}

function extractBearerToken(req) {
  const header = req.get('authorization') || ''
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match ? match[1] : ''
}

function invalidateAdminSession(token) {
  if (!token) {
    return
  }
  adminSessions.delete(token)
}

function requireAdmin(req, res, next) {
  pruneExpiredAdminSessions()
  const token = extractBearerToken(req)
  if (!token) {
    res.status(401).json({ error: 'Admin login required.' })
    return
  }

  const session = adminSessions.get(token)
  if (!session || session.appToken !== req.appSessionToken || session.expiry <= Date.now()) {
    if (session?.expiry <= Date.now()) adminSessions.delete(token)
    res.status(401).json({ error: 'Admin session is invalid or expired.' })
    return
  }

  session.expiry = Date.now() + sessionTtlMs
  next()
}

function pruneExpiredAdminSessions(now = Date.now()) {
  if (now - lastCleanupAt < cleanupIntervalMs) {
    return
  }

  for (const [token, { expiry }] of adminSessions.entries()) {
    if (expiry < now) {
      adminSessions.delete(token)
    }
  }
  lastCleanupAt = now
}

function getAdminSessionCount() {
  return adminSessions.size
}

export {
  createAdminSession,
  extractBearerToken,
  getAdminSessionCount,
  invalidateAdminForApp,
  invalidateAdminSession,
  pruneExpiredAdminSessions,
  requireAdmin,
}
