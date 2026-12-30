import {
  cacheEmbeddingBlob,
  embeddingCacheKey,
  ensureEmbeddingsTable,
  fetchEmbeddingBatch,
  resolveEmbeddingPrecomputeConfig,
} from './retrieval.mjs';

const DEFAULT_DEBOUNCE_MS = 150;
const DEFAULT_MIN_INTERVAL_MS = 200;
const DEFAULT_MAX_QUEUE_SIZE = 2000;
const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_BASE_BACKOFF_MS = 1000;
const DEFAULT_MAX_BACKOFF_MS = 300000;

function formatSafeFailureStatus(error) {
  const match = /^检索服务调用失败（HTTP (\d+)）$/.exec(String(error?.message ?? ''));
  return match ? `（HTTP ${match[1]}）` : '';
}

function existingCacheKeys(db, keys) {
  const found = new Set();
  const chunkSize = 500;
  for (let i = 0; i < keys.length; i += chunkSize) {
    const slice = keys.slice(i, i + chunkSize);
    const ph = slice.map(() => '?').join(',');
    const rows = db.prepare(`SELECT cache_key FROM embeddings WHERE cache_key IN (${ph})`).all(...slice);
    for (const row of rows) found.add(row.cache_key);
  }
  return found;
}

/**
 * Lightweight, non-blocking background queue that precomputes Float32 BLOB
 * embeddings after writes/corrections/imports with dedup, batching, rate
 * limiting, exponential backoff, and graceful shutdown.
 */
export class EmbeddingPrecomputer {
  constructor(store, config, options = {}) {
    this.store = store;
    this.config = config;
    this.debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
    this.maxQueueSize = Math.max(1, options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE);
    this.maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
    this.baseBackoffMs = Math.max(1, options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS);
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? console;

    this.pending = new Map();
    this.inFlight = new Set();
    this.stopped = false;
    this.timer = null;
    this.timerDueAt = Infinity;
    this.activeRun = null;
    this.activeAbort = null;
    this.lastRequestAt = 0;
    this.metrics = {
      embedded: 0,
      skippedCached: 0,
      failed: 0,
      dropped: 0,
      batches: 0,
      retries: 0,
    };
  }

  enqueue(text) {
    if (this.stopped || typeof text !== 'string' || !text.trim()) return false;
    const key = embeddingCacheKey(this.config, text);
    if (this.store._embeddingMemCache?.has(key)) {
      this.metrics.skippedCached++;
      return false;
    }
    if (this.pending.has(key) || this.inFlight.has(key)) return false;
    if (this.pending.size >= this.maxQueueSize) {
      this.metrics.dropped++;
      return false;
    }
    this.pending.set(key, { key, text, attempts: 0, nextRetryAt: 0 });
    this._schedule(this.debounceMs);
    return true;
  }

  _schedule(delayMs) {
    if (this.stopped || this.activeRun) return;
    const targetDelay = Math.max(0, delayMs);
    const dueAt = this.now() + targetDelay;
    if (this.timer && this.timerDueAt <= dueAt) return;
    if (this.timer) clearTimeout(this.timer);
    this.timerDueAt = dueAt;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.timerDueAt = Infinity;
      this._kick();
    }, targetDelay);
    this.timer.unref?.();
  }

  _earliestRetryAt() {
    let earliest = Infinity;
    for (const item of this.pending.values()) {
      if (item.nextRetryAt < earliest) earliest = item.nextRetryAt;
    }
    return earliest;
  }

  _scheduleNext() {
    if (this.stopped || !this.pending.size) return;
    const currentTime = this.now();
    const earliest = this._earliestRetryAt();
    if (earliest > currentTime) {
      this._schedule(earliest - currentTime);
      return;
    }
    const elapsed = this.lastRequestAt > 0 ? currentTime - this.lastRequestAt : this.minIntervalMs;
    this._schedule(Math.max(0, this.minIntervalMs - elapsed));
  }

  _kick() {
    if (this.stopped || this.activeRun || !this.pending.size) return;
    const currentTime = this.now();
    const earliest = this._earliestRetryAt();
    if (earliest > currentTime) {
      this._schedule(earliest - currentTime);
      return;
    }
    if (this.lastRequestAt > 0 && currentTime - this.lastRequestAt < this.minIntervalMs) {
      this._schedule(this.minIntervalMs - (currentTime - this.lastRequestAt));
      return;
    }
    this.activeRun = this._processBatch().finally(() => {
      this.activeRun = null;
      this._scheduleNext();
    });
  }

  async _processBatch() {
    if (this.stopped) return;
    const db = this.store.db;
    const currentTime = this.now();
    const claimed = [];
    for (const [key, item] of this.pending) {
      if (claimed.length >= this.config.embeddingBatchSize) break;
      if (item.nextRetryAt > currentTime) continue;
      this.pending.delete(key);
      this.inFlight.add(key);
      claimed.push(item);
    }
    if (!claimed.length) return;

    let abort = null;
    try {
      ensureEmbeddingsTable(db);
      const mem = this.store._embeddingMemCache;
      if (mem?.size > 0 && !db.prepare('SELECT 1 FROM embeddings LIMIT 1').get()) {
        mem.clear();
      }
      const existing = existingCacheKeys(db, claimed.map(item => item.key));
      const activeTextStmt = db.prepare(
        'SELECT 1 FROM records r LEFT JOIN record_lifecycle l ON l.record_id=r.id WHERE r.text=? AND COALESCE(l.deleted,0)=0 LIMIT 1',
      );
      const toFetch = [];
      for (const item of claimed) {
        if (existing.has(item.key)) {
          this.metrics.skippedCached++;
        } else if (activeTextStmt.get(item.text)) {
          toFetch.push(item);
        }
      }
      if (this.stopped || !toFetch.length) return;

      const invalidationEpoch = this.store._embeddingInvalidationEpoch ?? 0;
      abort = new AbortController();
      this.activeAbort = abort;
      this.lastRequestAt = this.now();
      this.metrics.batches++;

      let blobs;
      try {
        blobs = await fetchEmbeddingBatch(toFetch, this.config, { signal: abort.signal });
      } catch (error) {
        if (this.stopped || abort.signal.aborted) return;
        this._handleBatchFailure(toFetch, error);
        return;
      }

      if (this.stopped || abort.signal.aborted) return;
      const invalidated = (this.store._embeddingInvalidationEpoch ?? 0) !== invalidationEpoch;
      const insertStmt = db.prepare('INSERT OR REPLACE INTO embeddings VALUES(?,?)');
      for (let i = 0; i < toFetch.length; i++) {
        const item = toFetch[i];
        // Never repopulate embeddings for records withdrawn/purged/superseded while in flight.
        if (invalidated && !activeTextStmt.get(item.text)) continue;
        insertStmt.run(item.key, blobs[i]);
        cacheEmbeddingBlob(this.store, item.key, blobs[i]);
        this.metrics.embedded++;
      }
    } finally {
      if (abort && this.activeAbort === abort) this.activeAbort = null;
      for (const item of claimed) this.inFlight.delete(item.key);
    }
  }

  _handleBatchFailure(items, error) {
    this.metrics.failed++;
    const status = formatSafeFailureStatus(error);
    let retried = 0;
    let dropped = 0;
    const currentTime = this.now();
    for (const item of items) {
      item.attempts++;
      if (item.attempts <= this.maxRetries && !this.stopped && !this.pending.has(item.key) && this.pending.size < this.maxQueueSize) {
        const delay = Math.min(this.maxBackoffMs, this.baseBackoffMs * (2 ** (item.attempts - 1)));
        item.nextRetryAt = currentTime + delay;
        this.pending.set(item.key, item);
        this.metrics.retries++;
        retried++;
      } else {
        this.metrics.dropped++;
        dropped++;
      }
    }
    // Never log credentials, request URLs, raw error messages, or record text.
    if (retried > 0) {
      this.logger?.warn?.(`向量预计算批处理失败${status}，将按退避策略重试（${retried} 条）`);
    } else if (dropped > 0) {
      this.logger?.warn?.(`向量预计算批处理失败${status}，已达重试上限并跳过（${dropped} 条）`);
    }
  }

  async flush() {
    while (!this.stopped) {
      if (this.activeRun) {
        await this.activeRun;
        continue;
      }
      const earliest = this._earliestRetryAt();
      if (!this.pending.size || earliest > this.now()) return;
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
        this.timerDueAt = Infinity;
      }
      this.activeRun = this._processBatch().finally(() => {
        this.activeRun = null;
        this._scheduleNext();
      });
      await this.activeRun;
    }
  }

  stop() {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      this.timerDueAt = Infinity;
    }
    this.pending.clear();
    this.activeAbort?.abort();
    return this.activeRun ?? Promise.resolve();
  }

  stats() {
    return {
      enabled: true,
      queued: this.pending.size,
      inFlight: this.inFlight.size,
      ...this.metrics,
    };
  }
}

export function createEmbeddingPrecomputer(store, options = undefined) {
  const config = resolveEmbeddingPrecomputeConfig(options);
  if (!config) return null;
  const opts = options && typeof options === 'object' ? options : {};
  return new EmbeddingPrecomputer(store, config, opts);
}
