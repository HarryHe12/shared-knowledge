#!/usr/bin/env node
// Idempotent operator script to backfill record_content_hashes for an existing SQLite database.
import {DatabaseSync} from 'node:sqlite';
import {existsSync, lstatSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {parseArgs} from 'node:util';
import {backfillContentHashes} from '../src/store.mjs';

let db;
try {
  const {values} = parseArgs({
    options: {
      db: {type: 'string'},
      'dry-run': {type: 'boolean', default: false},
    },
  });
  const dbPath = values.db;
  if (!dbPath || !isAbsolute(dbPath) || !existsSync(dbPath) || !lstatSync(dbPath).isFile()) {
    throw new Error('explicit_existing_absolute_db_required');
  }
  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON');
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='records'").get()) {
    throw new Error('required_existing_schema_missing');
  }
  if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') {
    throw new Error('existing_database_integrity_failed');
  }
  const totalRecords = db.prepare('SELECT COUNT(*) AS n FROM records').get().n;
  const hasHashTable = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='record_content_hashes'").get());
  const existingHashes = hasHashTable ? db.prepare('SELECT COUNT(*) AS n FROM record_content_hashes').get().n : 0;
  if (values['dry-run']) {
    const missing = hasHashTable
      ? db.prepare('SELECT COUNT(*) AS n FROM records r WHERE NOT EXISTS (SELECT 1 FROM record_content_hashes h WHERE h.record_id = r.id)').get().n
      : totalRecords;
    console.log(JSON.stringify({
      ok: true,
      dry_run: true,
      total_records: totalRecords,
      existing_hashes: existingHashes,
      missing_hashes: missing,
    }));
  } else {
    const {backfilled} = backfillContentHashes(db);
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').all().length) {
      throw new Error('migrated_database_integrity_failed');
    }
    const afterHashes = db.prepare('SELECT COUNT(*) AS n FROM record_content_hashes').get().n;
    console.log(JSON.stringify({
      ok: true,
      dry_run: false,
      total_records: totalRecords,
      backfilled,
      total_hashes: afterHashes,
    }));
  }
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    error: /^[a-z_]+$/.test(error?.message || '') ? error.message : 'backfill_content_hashes_failed',
  }));
  process.exitCode = 1;
} finally {
  db?.close();
}
