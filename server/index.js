import { readFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'path'
import { fileURLToPath } from 'url'
import { app } from './app.js'
import { host, port, tlsCertFile, tlsKeyFile } from './config.js'
import { dbReady, buildInvoicePayload, generateExcelInvoice, generatePdfInvoice } from './invoice-core.js'

const entryFile = fileURLToPath(import.meta.url)
const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === entryFile

if (isDirectRun) {
  const server = tlsCertFile
    ? https.createServer({ cert: readFileSync(tlsCertFile), key: readFileSync(tlsKeyFile), minVersion: 'TLSv1.2' }, app)
    : http.createServer(app)
  await dbReady
  server.listen(port, host, () => {
    console.log(`Invoice server running on ${tlsCertFile ? 'https' : 'http'}://${host === '::1' ? '[::1]' : host}:${server.address().port}`)
  })
}

export { app, buildInvoicePayload, generateExcelInvoice, generatePdfInvoice }
