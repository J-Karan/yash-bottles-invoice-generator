import assert from 'node:assert/strict'
import { it } from 'node:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dbReady } from './invoice-core.js'

it('leaves an occupied server port alone and coordinates deployment backups offline', () => {
  const launcher = fs.readFileSync('start-lan-server.bat', 'utf8')
  assert.equal(/taskkill/i.test(launcher.slice(launcher.indexOf('\n:prepare_port'))), false)
  const deploy = fs.readFileSync('deploy-nyx.ps1', 'utf8')
  const stop = deploy.indexOf('systemctl stop')
  const backup = deploy.indexOf('node "$tools/scripts/backup.mjs"')
  assert.ok(stop > 0 && stop < backup && backup < deploy.indexOf('git merge'))
  assert.match(deploy.slice(stop, backup), /trap .*systemctl start.*EXIT/)
})

function node(args, env = {}) {
  const result = spawnSync(process.execPath, args, {
    env: { ...process.env, ...env }, encoding: 'utf8', timeout: 15000,
  })
  assert.ifError(result.error)
  return result
}

it('defaults to loopback and refuses plaintext network listeners or incomplete TLS configuration', () => {
  const config = host => node(['--input-type=module', '-e', "console.log((await import('./server/config.js')).host)"],
    { HOST: host, TLS_CERT_FILE: '', TLS_KEY_FILE: '' })
  assert.equal(config('').stdout.trim(), '127.0.0.1')
  assert.match(config('0.0.0.0').stderr, /TLS/)
  const partial = node(['--input-type=module', '-e', "await import('./server/config.js')"],
    { HOST: '127.0.0.1', TLS_CERT_FILE: 'incomplete', TLS_KEY_FILE: '' })
  assert.match(partial.stderr, /TLS/)
})

it('excludes a second writer before journal recovery, including an offline backup', async () => {
  await dbReady
  const contender = node(['--input-type=module', '-e', "await (await import('./server/invoice-core.js')).dbReady"])
  assert.notEqual(contender.status, 0)
  assert.match(contender.stderr, /runtime is already in use/i)
  const runtime = process.env.INVOICE_RUNTIME_DIR
  const busy = node(['scripts/backup.mjs', runtime, path.join(runtime, 'busy-copy')])
  assert.match(busy.stderr, /runtime is already in use/i)
})

it('restores a consistent offline snapshot to a fresh runtime and refuses overwrite or pending recovery', () => {
  const root = fs.mkdtempSync(path.join(process.env.INVOICE_RUNTIME_DIR, 'restore-drill-'))
  const source = path.join(root, 'source')
  const backup = path.join(root, 'backup')
  const restore = path.join(root, 'restore')
  const masters = path.join(source, 'data', 'masters')
  fs.mkdirSync(masters, { recursive: true })
  fs.writeFileSync(path.join(masters, 'Buyers_Master.csv'), 'Buyer_Code,Buyer_Name\nTEST,Synthetic\n')
  fs.writeFileSync(path.join(masters, 'Items_Master.csv'), 'Item_Code,Description,HSN_Code,Gross_Rate,Non_Taxable_Rate,Bottles_Per_Bag\nA,Test,70109000,10,2,100\n')
  const issue = runtime => node(['--input-type=module', '-e', `
    const core = await import('./server/invoice-core.js')
    const { invoice } = await core.generateAndSaveInvoice({
      requestId: 'restore-drill-001', buyerCode: 'TEST', shipToOptionId: 'bill_to',
      invoiceDate: '2030-04-01', vehicleNumber: 'MH01TEST01', lineItems: [{ itemCode: 'A', bags: '1' }]
    })
    console.log(invoice.invoiceKey)
  `], { INVOICE_RUNTIME_DIR: runtime })
  const original = issue(source)
  assert.equal(original.status, 0, original.stderr)
  const crash = node(['--input-type=module', '-e', `
    await (await import('./server/invoice-core.js')).dbReady
    console.log('ready')
    process.kill(process.pid, 'SIGKILL')
  `], { INVOICE_RUNTIME_DIR: source })
  assert.equal(crash.stdout.trim(), 'ready')
  assert.notEqual(crash.status, 0)
  const restart = issue(source)
  assert.equal(restart.status, 0, restart.stderr)
  assert.equal(restart.stdout.trim(), '001-2030-31')
  const snapshot = target => node(['scripts/backup.mjs', source, target])
  const result = snapshot(backup)
  assert.equal(result.status, 0, result.stderr)
  assert.ok(fs.existsSync(path.join(backup, 'COMPLETE')))
  assert.notEqual(snapshot(backup).status, 0)
  fs.mkdirSync(path.join(restore, 'data', 'masters'), { recursive: true })
  for (const csv of ['Buyers_Master.csv', 'Items_Master.csv']) {
    fs.copyFileSync(path.join(backup, csv), path.join(restore, 'data', 'masters', csv))
  }
  const dbFile = path.join(restore, 'data', 'invoice-app.sqlite')
  fs.copyFileSync(path.join(backup, 'invoice-app.sqlite'), dbFile)
  const extract = spawnSync('tar', ['-xzf', 'generated.tar.gz', '-C', restore], { cwd: backup })
  assert.equal(extract.status, 0, String(extract.stderr))
  const db = new DatabaseSync(dbFile, { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    assert.equal(db.prepare('SELECT total FROM invoices').get().total, 1144)
    assert.equal(db.prepare('SELECT next_serial FROM invoice_sequences').get().next_serial, 2)
  } finally { db.close() }
  for (const [folder, ext] of [['excel', 'xlsx'], ['pdf', 'pdf']]) {
    const file = path.join('generated', folder, '2030-31', '04-April', '001-2030-31.' + ext)
    assert.deepEqual(fs.readFileSync(path.join(restore, file)), fs.readFileSync(path.join(source, file)))
  }
  const replay = issue(restore)
  assert.equal(replay.status, 0, replay.stderr)
  assert.equal(replay.stdout.trim(), '001-2030-31')
  fs.mkdirSync(path.join(source, 'data', 'invoice-publications', 'unfinished'))
  assert.match(snapshot(path.join(root, 'incomplete')).stderr, /pending|recovery/i)
})
