import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { dataDir } from './config.js'

const journalDir = path.join(dataDir, 'invoice-publications')

function remove(file) {
  try { fs.unlinkSync(file) } catch (error) { if (error.code !== 'ENOENT') throw error }
}

export function preparePublication(targets, temporary, oldTargets) {
  fs.mkdirSync(journalDir, { recursive: true })
  const id = randomUUID()
  const directory = path.join(journalDir, id)
  const entries = ['excel', 'pdf'].map((kind) => {
    const target = targets[kind].absolutePath
    const exists = fs.existsSync(target)
    if (exists && !fs.statSync(target).isFile()) throw new Error('Invoice output path is not a file.')
    return { target, temporary: temporary[kind], backup: path.join(directory, kind), exists }
  })
  fs.mkdirSync(directory)
  for (const entry of entries) {
    if (entry.exists) fs.copyFileSync(entry.target, entry.backup)
  }
  const obsolete = oldTargets ? ['excel', 'pdf'].map((kind) => oldTargets[kind].absolutePath)
    .filter((file) => !entries.some((entry) => entry.target === file)) : []
  const journal = { id, directory, entries, obsolete }
  writeManifest(journal)
  return journal
}

function writeManifest(journal) {
  const file = path.join(journal.directory, 'manifest')
  fs.writeFileSync(file + '.pending', JSON.stringify(journal), { flush: true })
  fs.renameSync(file + '.pending', file + '.json')
}

export function prepareDeletion(files) {
  const id = randomUUID()
  const directory = path.join(journalDir, id)
  const entries = files.filter(file => fs.existsSync(file)).map((target, index) => {
    if (!fs.statSync(target).isFile()) throw new Error('Invoice output path is not a file.')
    return { target, backup: path.join(directory, String(index)) }
  })
  fs.mkdirSync(directory, { recursive: true })
  const journal = { id, directory, entries, operation: 'delete' }
  writeManifest(journal)
  return journal
}

export function publishFiles(journal, db) {
  for (const entry of journal.entries) {
    if (journal.operation === 'delete') fs.renameSync(entry.target, entry.backup)
    else fs.renameSync(entry.temporary, entry.target)
  }
  db.prepare('INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?)')
    .run(`publication:${journal.id}`, 'committed')
}

export function finishPublication(journal, db) {
  const key = `publication:${journal.id}`
  const committed = db.prepare('SELECT 1 FROM app_settings WHERE setting_key = ?').get(key)
  if (journal.operation === 'delete') {
    if (!committed) {
      for (const entry of journal.entries) {
        if (fs.existsSync(entry.backup)) fs.renameSync(entry.backup, entry.target)
      }
    }
  } else if (committed) {
    for (const file of journal.obsolete) remove(file)
  } else {
    for (const entry of journal.entries) {
      if (entry.exists) fs.copyFileSync(entry.backup, entry.target)
      else remove(entry.target)
    }
  }
  for (const entry of journal.entries) if (entry.temporary) remove(entry.temporary)
  // Delete the manifest before its backups; recovery is repeatable until this point.
  remove(path.join(journal.directory, 'manifest.json'))
  for (const entry of journal.entries) remove(entry.backup)
  fs.rmSync(journal.directory, { recursive: true, force: true })
  db.prepare('DELETE FROM app_settings WHERE setting_key = ?').run(key)
}

export function recoverPublications(db) {
  fs.mkdirSync(journalDir, { recursive: true })
  for (const entry of fs.readdirSync(journalDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = path.join(journalDir, entry.name)
    const manifest = path.join(dir, 'manifest.json')
    const pendingManifest = path.join(dir, 'manifest.pending')

    if (fs.existsSync(manifest)) {
      finishPublication(JSON.parse(fs.readFileSync(manifest, 'utf8')), db)
    } else if (fs.existsSync(pendingManifest)) {
      // No file moves may begin before the final manifest exists.
      fs.rmSync(dir, { recursive: true, force: true })
    } else {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // ignore cleanup error
      }
    }
  }
  // A crash after removing a completed journal can leave just its commit marker.
  for (const { setting_key: key } of db.prepare("SELECT setting_key FROM app_settings WHERE setting_key LIKE 'publication:%'").all()) {
    if (!fs.existsSync(path.join(journalDir, key.slice('publication:'.length)))) {
      db.prepare('DELETE FROM app_settings WHERE setting_key = ?').run(key)
    }
  }
}
