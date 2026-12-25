import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { pruneExpiredAttempts } from './rate-limit.js'
import { safeEqual } from './secret-utils.js'
import { maxBagsPerLine } from './invoice-rules.js'

process.env.ADMIN_PASSWORD ||= 'test-admin-password'
process.env.APP_PASSWORD ||= 'test-app-password'
process.env.PAYMENT_PASSWORD ||= 'test-payment-password'
process.env.READONLY_USERNAME ||= 'test-readonly'
process.env.READONLY_PASSWORD ||= 'test-readonly-password'

describe('safeEqual', () => {
  it('matches identical secrets only', () => {
    assert.equal(safeEqual('same-secret', 'same-secret'), true)
    assert.equal(safeEqual('same-secret', 'other-secret'), false)
    assert.equal(safeEqual('same-secret', 'short'), false)
    assert.equal(safeEqual('', ''), false)
    assert.equal(safeEqual(null, null), false)
    assert.equal(safeEqual('same-secret', ''), false)
    assert.equal(safeEqual('', 'same-secret'), false)
  })
})

describe('request hardening', () => {
  it('binds admin access to the parent session and revokes it on app logout', async () => {
    const { getAdminSessionCount } = await import('./admin-session.js')
    await withTestServer(async base => {
      const first = await loginForTest(base)
      const second = await loginForTest(base)
      const initial = getAdminSessionCount()
      const login = await fetch(base + '/api/admin/login', {
        method: 'POST', headers: { 'X-Invoice-Session': first, 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }),
      })
      assert.equal(login.status, 200)
      const { token } = await login.json()
      const check = session => fetch(base + '/api/admin/session', {
        headers: { 'X-Invoice-Session': session, Authorization: 'Bearer ' + token },
      })
      try {
        assert.equal((await check(second)).status, 401)
        assert.equal((await check(first)).status, 200)
        await logoutForTest(base, first)
        assert.equal(getAdminSessionCount(), initial)
        assert.equal((await check(second)).status, 401)
      } finally {
        await logoutForTest(base, second)
      }
    })
  })

  it('returns JSON errors for malformed and oversized JSON bodies', async () => {
    await withTestServer(async (baseUrl) => {
      const malformed = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: '{"username":',
      })
      assert.equal(malformed.status, 400)
      assert.deepEqual(await malformed.json(), { error: 'Request body must be valid JSON.' })

      const oversized = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          username: 'jkaran',
          password: 'x'.repeat(40 * 1024),
        }),
      })
      assert.equal(oversized.status, 413)
      assert.deepEqual(await oversized.json(), { error: 'Request body is too large.' })
    })
  })

  it('rejects unsafe invoice keys before building download headers', async () => {
    await withTestServer(async (baseUrl) => {
      const token = await loginForTest(baseUrl)
      try {
        const response = await fetch(`${baseUrl}/api/eway/invoices/${encodeURIComponent('bad"key')}/bulk-json`, {
          headers: {
            'X-Invoice-Session': token,
          },
        })

        assert.equal(response.status, 400)
        assert.equal(response.headers.get('content-disposition'), null)
        assert.deepEqual(await response.json(), { error: 'Invoice key format is invalid.' })
      } finally {
        await logoutForTest(baseUrl, token)
      }
    })
  })

  it('invalidates previous session token when re-authenticating', async () => {
    await withTestServer(async (baseUrl) => {
      const firstToken = await loginForTest(baseUrl)
      const sessionBefore = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { 'X-Invoice-Session': firstToken },
      })
      assert.equal(sessionBefore.status, 200)

      const secondTokenResponse = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Invoice-Session': firstToken,
        },
        body: JSON.stringify({
          username: process.env.APP_USERNAME || 'jkaran',
          password: process.env.APP_PASSWORD,
        }),
      })
      const { token: secondToken } = await secondTokenResponse.json()
      assert.notEqual(firstToken, secondToken)

      const sessionAfter = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { 'X-Invoice-Session': firstToken },
      })
      assert.equal(sessionAfter.status, 401)

      await logoutForTest(baseUrl, secondToken)
    })
  })

  it('rejects out-of-range distanceKm for eway bulk-json', async () => {
    await withTestServer(async (baseUrl) => {
      const token = await loginForTest(baseUrl)
      try {
        const response = await fetch(`${baseUrl}/api/eway/invoices/001-2026-27/bulk-json?distanceKm=5000`, {
          headers: { 'X-Invoice-Session': token },
        })
        assert.equal(response.status, 400)
        assert.deepEqual(await response.json(), { error: 'Distance must be between 1 and 4000 km.' })
      } finally {
        await logoutForTest(baseUrl, token)
      }
    })
  })

  it('returns JSON 404s for unknown api and app paths instead of Express HTML', async () => {
    await withTestServer(async (baseUrl) => {
      const token = await loginForTest(baseUrl)
      try {
        const apiMiss = await fetch(`${baseUrl}/api/no-such-route`, {
          headers: { 'X-Invoice-Session': token },
        })
        assert.equal(apiMiss.status, 404)
        assert.equal(apiMiss.headers.get('content-type'), 'application/json; charset=utf-8')

        const appMiss = await fetch(`${baseUrl}/no-such-page`)
        assert.equal(appMiss.status, 404)

        const postMiss = await fetch(`${baseUrl}/no-such-page`, { method: 'POST' })
        assert.equal(postMiss.status, 404)
        assert.equal(postMiss.headers.get('content-type'), 'application/json; charset=utf-8')
        assert.deepEqual(await postMiss.json(), { error: 'Not found.' })

        const deleteMiss = await fetch(`${baseUrl}/nope`, { method: 'DELETE' })
        assert.equal(deleteMiss.status, 404)
        assert.equal(deleteMiss.headers.get('content-type'), 'application/json; charset=utf-8')
      } finally {
        await logoutForTest(baseUrl, token)
      }
    })
  })

  it('sets Cache-Control no-store case-insensitively on API and download paths', async () => {
    await withTestServer(async (baseUrl) => {
      const token = await loginForTest(baseUrl)
      try {
        for (const reqPath of ['/api/masters', '/API/masters', '/downloads/pdf/missing.pdf', '/DOWNLOADS/pdf/missing.pdf']) {
          const response = await fetch(`${baseUrl}${reqPath}`, {
            headers: { 'X-Invoice-Session': token },
          })
          assert.equal(response.headers.get('cache-control'), 'no-store', `expected no-store for ${reqPath}`)
          assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin')
          assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin')
        }
      } finally {
        await logoutForTest(baseUrl, token)
      }
    })
  })

  it('sets Content-Disposition attachment on protected invoice downloads', async () => {
    const fs = await import('node:fs/promises')
    const path = await import('node:path')
    const { generatedPdfDir } = await import('./config.js')
    const fixtureFile = path.join(generatedPdfDir, 'security-attachment-check.pdf')
    await fs.writeFile(fixtureFile, '%PDF-1.4\n%test\n')
    try {
      await withTestServer(async (baseUrl) => {
        const token = await loginForTest(baseUrl)
        try {
          const response = await fetch(`${baseUrl}/downloads/pdf/security-attachment-check.pdf`, {
            headers: { 'X-Invoice-Session': token },
          })
          assert.equal(response.status, 200)
          assert.equal(response.headers.get('cache-control'), 'no-store')
          assert.match(response.headers.get('content-disposition') || '', /^attachment\b/i)
        } finally {
          await logoutForTest(baseUrl, token)
        }
      })
    } finally {
      await fs.rm(fixtureFile, { force: true })
    }
  })

  it('excludes localhost dev origins from default CORS allowlist', async () => {
    await withTestServer(async (baseUrl) => {
      const prodOrigin = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://invoice.yashbottles.in' },
      })
      assert.equal(prodOrigin.headers.get('access-control-allow-origin'), 'https://invoice.yashbottles.in')

      for (const devOrigin of ['http://localhost:5173', 'http://127.0.0.1:5173', 'https://evil.example']) {
        const response = await fetch(`${baseUrl}/api/health`, {
          headers: { Origin: devOrigin },
        })
        assert.equal(response.headers.get('access-control-allow-origin'), null, `unexpected CORS allow for ${devOrigin}`)
      }
    })
  })

  it('rejects non-string credential payloads instead of coercing arrays', async () => {
    await withTestServer(async (baseUrl) => {
      const appArrayLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: [process.env.APP_USERNAME || 'jkaran'],
          password: [process.env.APP_PASSWORD],
        }),
      })
      assert.equal(appArrayLogin.status, 401)
      assert.deepEqual(await appArrayLogin.json(), { error: 'Invalid username or password.' })

      const token = await loginForTest(baseUrl)
      try {
        const adminArrayLogin = await fetch(`${baseUrl}/api/admin/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Invoice-Session': token,
          },
          body: JSON.stringify({ password: [process.env.ADMIN_PASSWORD] }),
        })
        assert.equal(adminArrayLogin.status, 401)
        assert.deepEqual(await adminArrayLogin.json(), { error: 'Invalid admin password.' })
      } finally {
        await logoutForTest(baseUrl, token)
      }
    })
  })

  it('rate limits login per forwarded client ip, not globally', async () => {
    await withTestServer(async (baseUrl) => {
      const badLogin = (forwardedFor) =>
        fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': forwardedFor,
          },
          body: JSON.stringify({ username: 'jkaran', password: 'wrong-password' }),
        })

      let lastStatus = 0
      let lastResponse = null
      for (let attempt = 1; attempt <= 11; attempt += 1) {
        lastResponse = await badLogin('203.0.113.5')
        lastStatus = lastResponse.status
        await lastResponse.json()
      }
      assert.equal(lastStatus, 429)
      assert.ok(Number(lastResponse.headers.get('retry-after')) > 0)

      const otherClient = await badLogin('203.0.113.6')
      assert.equal(otherClient.status, 401)
      await otherClient.json()

      // Trailing slash path variation shares the same rate limit bucket
      const trailingSlashAttempt = await fetch(`${baseUrl}/api/auth/login/`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '203.0.113.5',
        },
        body: JSON.stringify({ username: 'jkaran', password: 'wrong-password' }),
      })
      assert.equal(trailingSlashAttempt.status, 429)
      await trailingSlashAttempt.json()
    })
  })

  it('neutralizes spreadsheet formula text before writing Excel cells', async () => {
    const { safeExcelText } = await import('./excel-generator.js')

    assert.equal(safeExcelText('=HYPERLINK("https://bad.example")'), '\'=HYPERLINK("https://bad.example")')
    assert.equal(safeExcelText('@SUM(1,1)'), "'@SUM(1,1)")
    assert.equal(safeExcelText('Normal customer'), 'Normal customer')
  })

  it('enforces default-deny read-only access and blocks escalation even with valid secrets', async () => {
    const fs = await import('node:fs/promises')
    const path = await import('node:path')
    const { generatedPdfDir } = await import('./config.js')
    const fixtureFile = path.join(generatedPdfDir, 'readonly-check.pdf')
    await fs.writeFile(fixtureFile, '%PDF-1.4\n%readonly\n')
    try {
      await withTestServer(async (baseUrl) => {
        const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: process.env.READONLY_USERNAME,
            password: process.env.READONLY_PASSWORD,
          }),
        })
        assert.equal(loginRes.status, 200)
        const loginData = await loginRes.json()
        assert.equal(loginData.role, 'readonly')
        const roToken = loginData.token
        const roHeaders = { 'X-Invoice-Session': roToken }

        try {
          const sessionRes = await fetch(`${baseUrl}/api/auth/session`, { headers: roHeaders })
          assert.equal(sessionRes.status, 200)
          assert.deepEqual(await sessionRes.json(), { ok: true, role: 'readonly' })

          // Allowed read routes
          assert.equal((await fetch(`${baseUrl}/api/masters`, { headers: roHeaders })).status, 200)
          const historyRes = await fetch(`${baseUrl}/api/invoices/history`, { headers: roHeaders })
          assert.equal(historyRes.status, 200)
          const historyData = await historyRes.json()
          assert.ok(historyData.invoices.length > 0)
          const sampleKey = historyData.invoices[0].invoiceKey
          assert.equal((await fetch(`${baseUrl}/api/invoices/${sampleKey}`, { headers: roHeaders })).status, 200)
          assert.equal((await fetch(`${baseUrl}/api/eway/readiness?key=${sampleKey}`, { headers: roHeaders })).status, 200)
          const ewayRes = await fetch(`${baseUrl}/api/eway/invoices/${sampleKey}/bulk-json`, { headers: roHeaders })
          assert.notEqual(ewayRes.status, 403)
          assert.equal((await fetch(`${baseUrl}/downloads/pdf/readonly-check.pdf`, { headers: roHeaders })).status, 200)

          // Blocked write, admin, payment, and unknown routes (even with real passwords and mixed case)
          const blockedChecks = [
            ['POST', '/api/invoices/generate', { buyerCode: 'B001', review: 'x', requestId: 'readonly-test-1' }],
            ['DELETE', `/api/invoices/${sampleKey}`, {}],
            ['POST', '/api/invoices/mark-paid', { password: process.env.PAYMENT_PASSWORD, batchRevision: 'x' }],
            ['POST', '/api/admin/login', { password: process.env.ADMIN_PASSWORD }],
            ['POST', '/API/ADMIN/LOGIN', { password: process.env.ADMIN_PASSWORD }],
            ['GET', '/api/admin/session'],
            ['GET', '/api/buyers'],
            ['POST', '/api/buyers', { Buyer_Code: 'X1', Buyer_Name: 'Nope' }],
            ['PUT', '/api/buyers/B001', { Buyer_Name: 'Nope' }],
            ['DELETE', '/api/buyers/B001'],
            ['GET', '/api/items'],
            ['POST', '/api/items', { Item_Code: 'X1', Description: 'Nope' }],
            ['PUT', '/api/items/I001', { Description: 'Nope' }],
            ['DELETE', '/api/items/I001'],
            ['POST', '/api/any-future-route', {}],
          ]
          for (const [method, reqPath, body] of blockedChecks) {
            const response = await fetch(`${baseUrl}${reqPath}`, {
              method,
              headers: {
                ...roHeaders,
                ...(body ? { 'Content-Type': 'application/json' } : {}),
              },
              ...(body ? { body: JSON.stringify(body) } : {}),
            })
            assert.equal(response.status, 403, `expected 403 for readonly ${method} ${reqPath}, got ${response.status}`)
          }

          // Wrong password for readonly username fails with 401
          const badRo = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.44' },
            body: JSON.stringify({ username: process.env.READONLY_USERNAME, password: 'wrong-password' }),
          })
          assert.equal(badRo.status, 401)
        } finally {
          const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: roHeaders })
          assert.equal(logoutRes.status, 200)
        }
      })
    } finally {
      await fs.rm(fixtureFile, { force: true })
    }
  })

  it('rejects partial or colliding readonly env config at startup', async () => {
    const { spawnSync } = await import('node:child_process')
    const partial = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./server/config.js')"], {
      env: { ...process.env, READONLY_USERNAME: 'viewer', READONLY_PASSWORD: '' },
      encoding: 'utf8',
    })
    assert.notEqual(partial.status, 0)
    assert.match(partial.stderr, /READONLY_USERNAME and READONLY_PASSWORD/)

    const collision = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./server/config.js')"], {
      env: { ...process.env, APP_USERNAME: 'jkaran', READONLY_USERNAME: 'jkaran', READONLY_PASSWORD: 'some-password' },
      encoding: 'utf8',
    })
    assert.notEqual(collision.status, 0)
    assert.match(collision.stderr, /must differ from APP_USERNAME/)
  })

  it('rejects malformed invoice dates, vehicle numbers, and extreme bag counts', async () => {
    const { buildInvoicePayload, dbReady, readBuyers, readItems } = await import('./invoice-core.js')
    await dbReady
    const [buyer] = await readBuyers()
    const [item] = await readItems()

    await assert.rejects(
      () =>
        buildInvoicePayload({
          buyerCode: buyer.Buyer_Code,
          shipToOptionId: buyer.Default_Ship_To_Option_Id,
          vehicleNumber: 'MH12<script>',
          invoiceDate: '2026-05-29',
          lineItems: [{ itemCode: item.Item_Code, bags: '1' }],
        }),
      /Vehicle number can contain only letters, numbers, and hyphens/,
    )

    await assert.rejects(
      () =>
        buildInvoicePayload({
          buyerCode: buyer.Buyer_Code,
          shipToOptionId: buyer.Default_Ship_To_Option_Id,
          vehicleNumber: 'MH12AB1234',
          invoiceDate: 'May 29, 2026',
          lineItems: [{ itemCode: item.Item_Code, bags: '1' }],
        }),
      /Invoice date must use YYYY-MM-DD format/,
    )

    await assert.rejects(
      () =>
        buildInvoicePayload({
          buyerCode: buyer.Buyer_Code,
          shipToOptionId: buyer.Default_Ship_To_Option_Id,
          vehicleNumber: 'MH12AB1234',
          invoiceDate: '2026-05-29',
          lineItems: [{ itemCode: item.Item_Code, bags: String(maxBagsPerLine + 1) }],
        }),
      /Bags cannot exceed/,
    )
  })
})

describe('memory cleanup', () => {
  it('prunes expired rate limit attempts', () => {
    const attempts = new Map([
      ['expired', { count: 2, resetAt: 100 }],
      ['active', { count: 1, resetAt: 300 }],
    ])

    pruneExpiredAttempts(attempts, 200)

    assert.equal(attempts.has('expired'), false)
    assert.equal(attempts.has('active'), true)
  })

  it('prunes abandoned app and admin sessions when new sessions are created', async () => {
    const originalNow = Date.now
    const baseNow = originalNow()
    const {
      createAppSession,
      getAppSessionCount,
      invalidateAppSession,
    } = await import('./app-session.js')
    const {
      createAdminSession,
      getAdminSessionCount,
      invalidateAdminSession,
    } = await import('./admin-session.js')
    const appTtlMs = 1000 * 60 * 60 * 12
    const adminTtlMs = 1000 * 60 * 60 * 8
    const cleanupDelayMs = 1000 * 60 * 15 + 1
    let appToken = ''
    let freshAppToken = ''
    let adminToken = ''
    let freshAdminToken = ''

    try {
      Date.now = () => baseNow
      appToken = createAppSession()
      adminToken = createAdminSession(appToken)

      Date.now = () => baseNow + Math.max(appTtlMs, adminTtlMs) + cleanupDelayMs
      freshAppToken = createAppSession()
      freshAdminToken = createAdminSession(freshAppToken)

      assert.equal(getAppSessionCount(), 1)
      assert.equal(getAdminSessionCount(), 1)
    } finally {
      Date.now = originalNow
      ;[appToken, freshAppToken].forEach(invalidateAppSession)
      ;[adminToken, freshAdminToken].forEach(invalidateAdminSession)
    }
  })
})

describe('stateFromGstin', () => {
  it('maps out-of-state GSTIN prefixes instead of falling back to Maharashtra', async () => {
    const { stateFromGstin } = await import('./eway-core.js')

    assert.deepEqual(stateFromGstin('29ABCDE1234F1Z5'), {
      stateName: 'KARNATAKA',
      stateCode: 29,
    })
    assert.deepEqual(stateFromGstin('07ABCDE1234F1Z5'), {
      stateName: 'DELHI',
      stateCode: 7,
    })
  })

  it('keeps Maharashtra mapping for current local buyers', async () => {
    const { stateFromGstin } = await import('./eway-core.js')

    assert.deepEqual(stateFromGstin('27BZCPA4008G1ZX'), {
      stateName: 'MAHARASHTRA',
      stateCode: 27,
    })
  })
})

async function withTestServer(callback) {
  const { app } = await import('./app.js')
  const server = app.listen(0, '127.0.0.1')

  await new Promise((resolve) => server.once('listening', resolve))
  const { port } = server.address()

  try {
    await callback(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }
}

async function loginForTest(baseUrl) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      username: process.env.APP_USERNAME || 'jkaran',
      password: process.env.APP_PASSWORD,
    }),
  })
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.ok(data.token)
  return data.token
}

async function logoutForTest(baseUrl, token) {
  await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: {
      'X-Invoice-Session': token,
    },
  })
}
