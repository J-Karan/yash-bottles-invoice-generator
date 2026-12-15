import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { acquireRuntimeLock } from '../server/runtime-lock.js'

if (process.argv.length !== 4) throw new Error('Usage: node scripts/backup.mjs RUNTIME NEW_BACKUP_DIR')
const runtime = fs.realpathSync(process.argv[2])
const destination = path.resolve(process.argv[3])
const data = path.join(runtime, 'data')
const file = 'invoice-app.sqlite'
fs.accessSync(path.join(data, file))
acquireRuntimeLock(data)
const journals = path.join(data, 'invoice-publications')
if (fs.existsSync(journals) && fs.readdirSync(journals).length) {
  throw new Error('Pending publication recovery. Start the server to recover before backing up.')
}
const parent = fs.realpathSync(path.dirname(destination))
const relative = path.relative(runtime, parent)
if (!relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) {
  throw new Error('Choose a backup location outside the runtime.')
}
fs.mkdirSync(destination, { mode: 0o700 })
const snapshot = path.join(destination, file)
const db = new DatabaseSync(path.join(data, file), { readOnly: true })
try {
  db.prepare('VACUUM INTO ?').run(snapshot)
} finally {
  db.close()
}
const copy = new DatabaseSync(snapshot, { readOnly: true })
try {
  if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      copy.prepare('PRAGMA foreign_key_check').get()) {
    throw new Error('Backup database failed integrity checks.')
  }
} finally {
  copy.close()
}
for (const name of ['Buyers_Master.csv', 'Items_Master.csv']) {
  fs.copyFileSync(path.join(data, 'masters', name), path.join(destination, name), fs.constants.COPYFILE_EXCL)
}
execFileSync('tar', ['-czf', 'generated.tar.gz', '-C', runtime, 'generated'], { cwd: destination })
fs.writeFileSync(path.join(destination, 'COMPLETE'), new Date().toISOString(), { flag: 'wx' })
