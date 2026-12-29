#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Store } from '../src/store.mjs';
import { databaseFile } from '../src/paths.mjs';
import { warmupEmbeddings } from '../src/retrieval.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ENV_FILE = resolve(HERE, '..', '.env.retrieval');

async function loadEnvFile(envPath) {
  try {
    const raw = await readFile(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = val;
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

const { values } = parseArgs({
  options: {
    db: { type: 'string' },
    'env-file': { type: 'string' },
    'batch-size': { type: 'string' },
    'project-id': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    quiet: { type: 'boolean', default: false },
  },
});

await loadEnvFile(values['env-file'] ? resolve(values['env-file']) : DEFAULT_ENV_FILE);

const dbPath = values.db ? resolve(values.db) : await databaseFile();
const store = new Store(dbPath);
try {
  const batchSize = values['batch-size'] ? Number(values['batch-size']) : undefined;
  const summary = await warmupEmbeddings(store, {
    projectId: values['project-id'],
    embeddingBatchSize: batchSize,
    dryRun: values['dry-run'],
    onProgress: values.quiet
      ? undefined
      : ({ done, total, embedded }) => {
          process.stderr.write(`\r[warmup-embeddings] ${done}/${total} (newly embedded: ${embedded})`);
        },
  });
  if (!values.quiet && summary.embedded > 0) process.stderr.write('\n');
  console.log(JSON.stringify({ db: dbPath, ...summary }, null, 2));
} finally {
  store.close();
}
