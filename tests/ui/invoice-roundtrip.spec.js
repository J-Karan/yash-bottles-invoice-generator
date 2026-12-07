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
      'Item_Code,Description,HSN_Code,Gross_Rate,Non_Taxable_Rate,Bottles_Per_Bag\nI001,Browser test item,7010,10,0,10')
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
    await page.route(/\/(api|downloads)\//, async route => {
      const url = new URL(route.request().url())
      await route.fulfill({ response: await route.fetch({ url: api + url.pathname + url.search }) })
    })
    await page.goto('/')
    await page.getByLabel('Username').fill(env.APP_USERNAME)
    await page.getByLabel('Password').fill(env.APP_PASSWORD)
    await page.getByRole('button', { name: 'Enter Workspace' }).click()
    await page.getByLabel('Vehicle number').fill('MH01TEST01')
    await page.getByRole('button', { name: 'Generate invoice', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Invoice saved', exact: true })).toBeDisabled()

    const appToken = await page.evaluate(() => localStorage.getItem('invoiceAppToken'))
    const headers = { 'X-Invoice-Session': appToken }
    const login = await page.request.post(api + '/api/admin/login', { headers, data: { password: env.ADMIN_PASSWORD } })
    expect(login.ok()).toBeTruthy()
    const update = await page.request.put(api + '/api/items/I001', {
      headers: { ...headers, Authorization: 'Bearer ' + (await login.json()).token },
      data: { Description: 'Changed item', HSN_Code: '7010', Gross_Rate: 20, Non_Taxable_Rate: 0, Bottles_Per_Bag: 50 },
    })
    expect(update.ok()).toBeTruthy()
    await page.reload()
    await page.getByRole('button', { name: /^(Invoice )?History$/ }).click()
    await page.getByRole('button', { name: /Edit invoice/ }).click()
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
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
    await fs.rm(runtime, { recursive: true, force: true })
  }
})
