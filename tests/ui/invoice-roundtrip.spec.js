import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { expect, test } from '@playwright/test'
import ExcelJS from 'exceljs'

test('an issued invoice survives a price change, a vehicle edit and both downloads', async ({ page }) => {
  const runtime = await fs.mkdtemp(path.join(os.tmpdir(), 'invoice-browser-'))
  const masters = path.join(runtime, 'data', 'masters')
  let child
  try {
    await fs.mkdir(masters, { recursive: true })
    await fs.writeFile(path.join(masters, 'Buyers_Master.csv'), 'Buyer_Code,Buyer_Name,City_State_Pin,GSTIN\n' +
      ['B001', 'B005', 'B008'].map(code => code + ',Test ' + code + ',Pune 411046,27ABCDE1234F1Z5').join('\n'))
    await fs.writeFile(path.join(masters, 'Items_Master.csv'),
      'Item_Code,Description,HSN_Code,Gross_Rate,Non_Taxable_Rate,Bottles_Per_Bag\nI001,Browser test item,7010,9,0,10')
    const env = { ...process.env, INVOICE_TEST_RUNTIME: '1', INVOICE_RUNTIME_DIR: runtime,
      APP_USERNAME: 'browser-test', APP_PASSWORD: 'fixture-app', ADMIN_PASSWORD: 'fixture-admin', PAYMENT_PASSWORD: 'fixture-payment' }
    child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { app } from './server/app.js'
      import { dbReady } from './server/invoice-core.js'
      await dbReady
      const server = app.listen(0, '127.0.0.1', () => process.send(server.address().port))
    `], { env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
    const [port] = await Promise.race([once(child, 'message'), once(child, 'exit').then(() => { throw Error('Test server exited before readiness') })])
    const api = 'http://127.0.0.1:' + port
    // Send this browser's requests to its own real Express/SQLite instance.
    let loseResponse = false
    let lastEdit
    await page.route(/\/(api|downloads)\//, async route => {
      const url = new URL(route.request().url())
      if (url.pathname === '/api/invoices/generate') lastEdit = route.request().postDataJSON()
      const response = await route.fetch({ url: api + url.pathname + url.search })
      if (loseResponse && url.pathname === '/api/invoices/generate' && response.ok()) {
        loseResponse = false
        return route.abort('failed')
      }
      await route.fulfill({ response })
    })
    await page.addInitScript(() => {
      localStorage.setItem('invoiceAppToken', 'obsolete')
      localStorage.setItem('invoiceAdminToken', 'obsolete')
    })
    await page.goto('/')
    await page.getByLabel('Username').fill(env.APP_USERNAME)
    await page.getByLabel('Password').fill(env.APP_PASSWORD)
    await page.getByRole('button', { name: 'Enter Workspace' }).click()
    await page.getByLabel('Vehicle number').fill('MH01TEST01')

    expect(await page.evaluate(() => localStorage.getItem('invoiceAppToken') === null)).toBe(true)
    expect(await page.evaluate(() => localStorage.getItem('invoiceAdminToken') === null)).toBe(true)
    await page.reload()
    await page.getByLabel('Vehicle number').fill('MH01TEST01')
    const appToken = await page.evaluate(() => sessionStorage.getItem('invoiceAppToken'))
    expect(Boolean(appToken)).toBe(true)
    const headers = { 'X-Invoice-Session': appToken }
    const login = await page.request.post(api + '/api/admin/login', { headers, data: { password: env.ADMIN_PASSWORD } })
    expect(login.ok()).toBeTruthy()
    const admin = { ...headers, Authorization: 'Bearer ' + (await login.json()).token }
    const priceChange = await page.request.put(api + '/api/items/I001', {
      headers: admin,
      data: { Description: 'Browser test item', HSN_Code: '7010', Gross_Rate: 10, Non_Taxable_Rate: 0, Bottles_Per_Bag: 10 },
    })
    expect(priceChange.ok()).toBeTruthy()
    const generate = page.getByRole('button', { name: 'Generate invoice', exact: true })
    await generate.click()
    await expect(page.getByRole('alert')).toContainText(/review/i)
    expect((await (await page.request.get(api + '/api/invoices/history', { headers })).json()).invoices).toHaveLength(0)
    const reclassified = await page.request.put(api + '/api/items/I001', {
      headers: admin,
      data: { Description: 'Browser test item', HSN_Code: '70109000', Gross_Rate: 10, Non_Taxable_Rate: 0, Bottles_Per_Bag: 10 },
    })
    expect(reclassified.ok()).toBeTruthy()
    const stale = page.waitForResponse(response => response.url().endsWith('/api/invoices/generate'))
    await generate.click()
    expect((await stale).status()).toBe(409)
    await expect(page.getByText('HSN 70109000', { exact: true }).first()).toBeAttached()
    await expect(generate).toBeEnabled()
    loseResponse = true
    await generate.click()
    await expect(page.getByRole('alert')).toContainText(/fetch|network|retry/i)
    await generate.click()
    await expect(page.getByRole('button', { name: 'Invoice saved', exact: true })).toBeDisabled()
    const update = await page.request.put(api + '/api/items/I001', {
      headers: admin,
      data: { Description: 'Changed item', HSN_Code: '7010', Gross_Rate: 20, Non_Taxable_Rate: 0, Bottles_Per_Bag: 50 },
    })
    expect(update.ok()).toBeTruthy()
    await page.reload()
    await page.getByRole('button', { name: /^(Invoice )?History$/ }).click()
    await page.getByRole('button', { name: /Edit invoice/ }).click()
    await expect(page.getByText('HSN 70109000', { exact: true }).first()).toBeAttached()
    await page.getByLabel('Vehicle number').fill('MH01TEST02')
    await page.getByRole('button', { name: 'Regenerate invoice' }).click()
    await expect(page.getByRole('button', { name: 'Invoice saved', exact: true })).toBeDisabled()

    for (const kind of ['Excel', 'PDF']) {
      const ready = page.waitForEvent('download')
      await page.getByRole('button', { name: 'Download ' + kind }).click()
      const file = await (await ready).path()
      if (kind === 'Excel') {
        const book = new ExcelJS.Workbook()
        await book.xlsx.readFile(file)
        const sheet = book.worksheets[0]
        expect(sheet.getCell('J4').text).toBe('MH01TEST02')
        expect(sheet.getCell('D13').value).toBe(10)
        expect(sheet.getCell('J28').result).toBe(118)
      } else expect((await fs.readFile(file)).subarray(0, 5).toString()).toBe('%PDF-')
    }
    const history = await (await page.request.get(api + '/api/invoices/history', { headers })).json()
    expect(history.invoices).toHaveLength(1)
    expect(history.invoices[0].total).toBe(118)
    const readinessUrl = api + '/api/eway/readiness?key='
    const absent = await page.request.get(readinessUrl + '987654-2001-02', { headers })
    expect((await absent.json()).invoices).toEqual([])
    const readiness = await (await page.request.get(readinessUrl + history.invoices[0].invoiceKey, { headers })).json()
    const [entry] = readiness.invoices
    const bulk = api + '/api/eway/invoices/' + entry.invoiceKey + '/bulk-json?distanceRevision=' + entry.distanceRevision
    const exported = await page.request.get(bulk, { headers })
    expect(exported.ok()).toBeTruthy()
    const { version, billLists: [bill] } = await exported.json()
    expect([version, bill.toPlace, bill.actualToStateCode, bill.totInvValue]).toEqual(['1.1.1026', 'Pune', 27, 118])
    await page.getByRole('button', { name: /^(Invoice )?History$/ }).click()
    await page.getByRole('button', { name: 'Mark Paid' }).click()
    const password = page.getByLabel('Payment Password')
    await password.fill(env.PAYMENT_PASSWORD)
    // A second operator edits the invoice after the fee confirmation opened.
    const change = await page.request.post(api + '/api/invoices/generate', {
      headers, data: { ...lastEdit, editRevision: history.invoices[0].editRevision, vehicleNumber: 'MH01TEST03' },
    })
    expect(change.ok()).toBeTruthy()
    expect((await page.request.get(bulk + '&distanceKm=70', { headers })).status()).toBe(409)
    const confirm = page.getByRole('button', { name: 'Confirm Payment' })
    await confirm.click()
    await expect(page.getByRole('dialog').getByRole('alert')).toContainText(/review/i)
    await expect(password).toHaveValue('')
    await password.fill(env.PAYMENT_PASSWORD)
    await confirm.click()
    await expect(page.getByRole('button', { name: 'Mark Paid' })).toBeDisabled()
    await page.getByRole('button', { name: /Delete invoice / }).click()
    const deleted = page.waitForResponse(response => response.request().method() === 'DELETE')
    await page.getByRole('button', { name: 'Delete invoice', exact: true }).click()
    expect((await deleted).status()).toBe(200)
    await expect(page.getByText(/^Invoice .* deleted$/)).toBeVisible()
    await expect(page.getByText('No matching invoices', { exact: true })).toBeVisible()
    expect((await (await page.request.get(api + '/api/invoices/history', { headers })).json()).invoices).toHaveLength(0)
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
    await fs.rm(runtime, { recursive: true, force: true })
  }
})
