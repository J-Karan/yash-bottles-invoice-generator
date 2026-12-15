import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// A separate SQLite file holds a process-lifetime lock without blocking invoice transactions.
export function acquireRuntimeLock(dataDir) {
  const lock = new DatabaseSync(path.join(dataDir, 'invoice-writer.sqlite'))
  try {
    lock.exec('BEGIN IMMEDIATE')
  } catch (error) {
    lock.close()
    if (error.errcode === 5 || error.errcode === 6) {
      throw new Error('Invoice runtime is already in use. Stop the other writer first.')
    }
    throw error
  }
  process.once('exit', () => lock.close())
}
