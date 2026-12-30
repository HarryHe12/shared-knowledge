import { createHash } from 'node:crypto';

const MODES = ['bm25', 'vector', 'hybrid', 'hybrid-rerank'];
const MAX_MEM_CACHE = 50000;

function parseOptionalNumber(val, fallback = null) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : NaN;
}

export function retrievalConfig(options = {}) {
  const mode = options.mode ?? process.env.TEAM_RETRIEVAL_MODE ??
    (process.env.TEAM_RERANK_URL ? 'hybrid-rerank' : process.env.TEAM_EMBEDDING_URL ? 'hybrid' : 'bm25');
  const embeddingBatchSize = parseOptionalNumber(
    options.embeddingBatchSize ?? process.env.TEAM_EMBEDDING_BATCH_SIZE,
    1,
  );
  const embeddingTimeoutMs = parseOptionalNumber(
    options.embeddingTimeoutMs ?? process.env.TEAM_EMBEDDING_TIMEOUT_MS,
    30000,
  );
  const rerankTimeoutMs = parseOptionalNumber(
    options.rerankTimeoutMs ?? process.env.TEAM_RERANK_TIMEOUT_MS,
    30000,
  );
  const rerankCandidates = parseOptionalNumber(
    options.rerankCandidates ?? process.env.TEAM_RERANK_CANDIDATES,
    60,
  );
  const rerankMinScore = parseOptionalNumber(
    options.rerankMinScore ?? process.env.TEAM_RERANK_MIN_SCORE,
    null,
  );
  const rerankFallback = options.rerankFallback ?? (process.env.TEAM_RERANK_FALLBACK !== '0');

  const config = {
    mode,
    embeddingUrl: options.embeddingUrl ?? process.env.TEAM_EMBEDDING_URL,
    embeddingModel: options.embeddingModel ?? process.env.TEAM_EMBEDDING_MODEL,
    embeddingKey: options.embeddingKey ?? process.env.TEAM_EMBEDDING_KEY ?? process.env.SILICONFLOW_API_KEY,
    embeddingBatchSize,
    embeddingTimeoutMs,
    rerankUrl: options.rerankUrl ?? process.env.TEAM_RERANK_URL,
    rerankModel: options.rerankModel ?? process.env.TEAM_RERANK_MODEL,
    rerankKey: options.rerankKey ?? process.env.TEAM_RERANK_KEY ?? process.env.SILICONFLOW_API_KEY,
    rerankTimeoutMs,
    rerankCandidates,
    rerankFallback: Boolean(rerankFallback),
    rerankMinScore,
    topK: options.topK ?? 15,
  };
  if (!MODES.includes(config.mode)) throw new Error('无效检索模式');
  if (!Number.isInteger(config.topK) || config.topK < 1 || config.topK > 40) throw new Error('topK 须为1—40');
  if (!Number.isInteger(config.embeddingBatchSize) || config.embeddingBatchSize < 1 || config.embeddingBatchSize > 128) {
    throw new Error('embeddingBatchSize 须为1—128');
  }
  if (!Number.isInteger(config.rerankCandidates) || config.rerankCandidates < 1 || config.rerankCandidates > 200) {
    throw new Error('rerankCandidates 须为1—200');
  }
  if (config.rerankMinScore !== null && (!Number.isFinite(config.rerankMinScore) || config.rerankMinScore < 0 || config.rerankMinScore > 1)) {
    throw new Error('rerankMinScore 须为0—1');
  }
  if (config.mode !== 'bm25' && (!config.embeddingUrl || !config.embeddingModel)) throw new Error('缺少 embedding 地址或模型配置');
  if (config.mode === 'hybrid-rerank' && (!config.rerankUrl || !config.rerankModel)) throw new Error('缺少 rerank 地址或模型配置');
  return config;
}

async function request(url, key, body, timeoutMs = 30000, signal = undefined) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(body),
    signal: combinedSignal,
  });
  // Never echo response bodies: gateways may include credentials or submitted text.
  if (!response.ok) throw new Error(`检索服务调用失败（HTTP ${response.status}）`);
  return response.json();
}

function isVectorLike(v) {
  return Array.isArray(v) || ArrayBuffer.isView(v);
}

export function cosine(a, b) {
  if (!isVectorLike(a) || !isVectorLike(b) || !a.length || a.length !== b.length) {
    throw new Error('无效向量');
  }
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('无效向量');
    dot += x * y;
    aa += x * x;
    bb += y * y;
  }
  if (!aa || !bb) throw new Error('向量范数不能为零');
  return dot / Math.sqrt(aa * bb);
}

export function encodeVector(vec) {
  if (!isVectorLike(vec) || !vec.length) throw new Error('无效向量');
  const f32 = new Float32Array(vec.length);
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const x = vec[i];
    if (!Number.isFinite(x)) throw new Error('无效向量');
    f32[i] = x;
    normSq += x * x;
  }
  if (!normSq) throw new Error('向量范数不能为零');
  return new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
}

export function decodeVector(raw) {
  if (raw instanceof Uint8Array) {
    if (raw.byteLength === 0 || raw.byteLength % 4 !== 0) throw new Error('无效向量');
    if (raw.byteOffset % 4 === 0) {
      return new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
    }
    const copy = raw.slice();
    return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
  }
  if (typeof raw === 'string') {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.length) throw new Error('无效向量');
    return Float32Array.from(parsed);
  }
  throw new Error('无效向量');
}

export function embeddingCacheKey(config, text) {
  return createHash('sha256')
    .update(JSON.stringify([config.embeddingUrl, config.embeddingModel, text]))
    .digest('hex');
}

function getMemCache(store) {
  if (!store._embeddingMemCache) store._embeddingMemCache = new Map();
  return store._embeddingMemCache;
}

function setMemCache(cache, key, vec) {
  if (cache.size >= MAX_MEM_CACHE && !cache.has(key)) {
    const firstKey = cache.keys().next().value;
    if (firstKey !== undefined) cache.delete(firstKey);
  }
  cache.set(key, vec);
}

export function fuse(lists) {
  const scores = new Map(), rows = new Map();
  for (const list of lists) list.forEach((r, i) => {
    scores.set(r.id, (scores.get(r.id) ?? 0) + 1 / (60 + i + 1)); rows.set(r.id, r);
  });
  return [...rows.values()].sort((a, b) => scores.get(b.id) - scores.get(a.id));
}

export function resolveEmbeddingPrecomputeConfig(options = {}) {
  if (options === false) return null;
  const opts = options && typeof options === 'object' ? options : {};
  const mode = opts.mode ?? process.env.TEAM_RETRIEVAL_MODE ??
    (process.env.TEAM_RERANK_URL ? 'hybrid-rerank' : process.env.TEAM_EMBEDDING_URL ? 'hybrid' : 'bm25');
  if (mode === 'bm25' || !MODES.includes(mode)) return null;
  const embeddingUrl = opts.embeddingUrl ?? process.env.TEAM_EMBEDDING_URL;
  const embeddingModel = opts.embeddingModel ?? process.env.TEAM_EMBEDDING_MODEL;
  if (!embeddingUrl || !embeddingModel) return null;
  const embeddingKey = opts.embeddingKey ?? process.env.TEAM_EMBEDDING_KEY ?? process.env.SILICONFLOW_API_KEY;
  const rawBatch = parseOptionalNumber(
    opts.embeddingBatchSize ?? process.env.TEAM_EMBEDDING_BATCH_SIZE,
    32,
  );
  const embeddingBatchSize = Number.isInteger(rawBatch) && rawBatch >= 1 && rawBatch <= 128 ? rawBatch : 32;
  const rawTimeout = parseOptionalNumber(
    opts.embeddingTimeoutMs ?? process.env.TEAM_EMBEDDING_TIMEOUT_MS,
    30000,
  );
  const embeddingTimeoutMs = Number.isFinite(rawTimeout) && rawTimeout >= 100 ? rawTimeout : 30000;
  return {
    mode,
    embeddingUrl,
    embeddingModel,
    embeddingKey,
    embeddingBatchSize,
    embeddingTimeoutMs,
  };
}

export function ensureEmbeddingsTable(db) {
  db.exec('CREATE TABLE IF NOT EXISTS embeddings(cache_key TEXT PRIMARY KEY,vector BLOB NOT NULL)');
}

export function cacheEmbeddingBlob(store, key, blob) {
  const f32 = decodeVector(blob);
  setMemCache(getMemCache(store), key, f32);
  return f32;
}

export async function fetchEmbeddingBatch(batch, config, { signal } = {}) {
  const input = batch.length === 1 ? batch[0].text : batch.map(item => item.text);
  const result = await request(
    config.embeddingUrl,
    config.embeddingKey,
    { model: config.embeddingModel, input, encoding_format: 'float' },
    config.embeddingTimeoutMs,
    signal,
  );
  const data = Array.isArray(result?.data) ? result.data : [];
  if (data.length !== batch.length) {
    throw new Error('无效向量返回数量');
  }
  const ordered = batch.length === 1
    ? [data[0]?.embedding]
    : [...data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map(d => d?.embedding);
  return ordered.map(vec => encodeVector(vec));
}

/**
 * Batch-resolve embeddings for an array of texts using:
 * 1) per-store in-memory Float32Array cache
 * 2) SQLite embeddings table (supports both compact Float32 BLOB and legacy JSON TEXT)
 * 3) remote embedding API in batches of config.embeddingBatchSize
 */
export async function embedTexts(store, texts, config, { unchanged } = {}) {
  ensureEmbeddingsTable(store.db);
  const mem = getMemCache(store);
  // Defense-in-depth: if SQLite embeddings table was cleared externally, drop stale memory entries.
  if (mem.size > 0 && !store.db.prepare('SELECT 1 FROM embeddings LIMIT 1').get()) {
    mem.clear();
  }

  const keyByText = new Map();
  const uniqueTexts = [];
  for (const text of texts) {
    if (!keyByText.has(text)) {
      keyByText.set(text, embeddingCacheKey(config, text));
      uniqueTexts.push(text);
    }
  }

  const vectorsByKey = new Map();
  const missingFromMem = [];
  for (const text of uniqueTexts) {
    const key = keyByText.get(text);
    const cached = mem.get(key);
    if (cached) {
      vectorsByKey.set(key, cached);
    } else {
      missingFromMem.push({ text, key });
    }
  }

  const missingFromDb = [];
  if (missingFromMem.length) {
    const chunkSize = 500;
    for (let i = 0; i < missingFromMem.length; i += chunkSize) {
      const slice = missingFromMem.slice(i, i + chunkSize);
      const ph = slice.map(() => '?').join(',');
      const rows = store.db.prepare(`SELECT cache_key, vector FROM embeddings WHERE cache_key IN (${ph})`).all(
        ...slice.map(item => item.key),
      );
      const found = new Map(rows.map(r => [r.cache_key, r.vector]));
      for (const item of slice) {
        if (found.has(item.key)) {
          const vec = decodeVector(found.get(item.key));
          vectorsByKey.set(item.key, vec);
          setMemCache(mem, item.key, vec);
        } else {
          missingFromDb.push(item);
        }
      }
    }
  }

  const batchSize = config.embeddingBatchSize;
  const insertStmt = store.db.prepare('INSERT OR REPLACE INTO embeddings VALUES(?,?)');

  for (let i = 0; i < missingFromDb.length; i += batchSize) {
    const batch = missingFromDb.slice(i, i + batchSize);
    const encodedBlobs = await fetchEmbeddingBatch(batch, config);
    unchanged?.();
    for (let j = 0; j < batch.length; j++) {
      const item = batch[j];
      const blob = encodedBlobs[j];
      insertStmt.run(item.key, blob);
      const f32 = cacheEmbeddingBlob(store, item.key, blob);
      vectorsByKey.set(item.key, f32);
    }
  }

  return texts.map(text => vectorsByKey.get(keyByText.get(text)));
}

/**
 * Shared vector + RRF + rerank ranking strictly over pre-authorized records.
 */
export async function rankAuthorizedRecords(store, authorizedRows, lexical, query, { config, unchanged } = {}) {
  const notes = config.mode === 'vector' ? [] : ['中文全文 BM25'];
  let hits = lexical;

  if (config.mode !== 'bm25' && authorizedRows.length) {
    const allTexts = [query, ...authorizedRows.map(r => r.text)];
    const vectors = await embedTexts(store, allTexts, config, { unchanged });
    const q = vectors[0];
    const ranked = [];
    for (let i = 0; i < authorizedRows.length; i++) {
      ranked.push({ ...authorizedRows[i], semantic_score: cosine(q, vectors[i + 1]) });
    }
    ranked.sort((a, b) => b.semantic_score - a.semantic_score);
    hits = config.mode === 'vector' ? ranked.slice(0, 40) : fuse([lexical, ranked.slice(0, 40)]);
    notes.push(config.mode === 'vector' ? '向量' : '向量 + RRF');
  }

  let rerankDegraded = false;
  let rerankFiltered = 0;

  if (config.mode === 'hybrid-rerank' && hits.length) {
    const candidates = hits.slice(0, config.rerankCandidates);
    try {
      const result = await request(
        config.rerankUrl,
        config.rerankKey,
        {
          model: config.rerankModel,
          query,
          documents: candidates.map(r => r.text),
          top_n: Math.min(config.topK, candidates.length),
          return_documents: false,
        },
        config.rerankTimeoutMs,
      );
      if (!Array.isArray(result.results) || !result.results.length || result.results.some(r =>
        !Number.isInteger(r.index) || !candidates[r.index] || !Number.isFinite(r.relevance_score))) {
        throw new Error('无效 rerank 结果');
      }
      const seen = new Set();
      const reranked = [];
      for (const r of [...result.results].sort((a, b) => b.relevance_score - a.relevance_score)) {
        if (seen.has(r.index)) continue;
        seen.add(r.index);
        if (config.rerankMinScore !== null && r.relevance_score < config.rerankMinScore) {
          rerankFiltered++;
          continue;
        }
        reranked.push({ ...candidates[r.index], rerank_score: r.relevance_score });
      }
      hits = reranked;
      notes.push('rerank');
    } catch (err) {
      if (!config.rerankFallback) throw err;
      rerankDegraded = true;
      notes.push('rerank降级');
    }
  }

  return {
    hits: hits.slice(0, config.topK),
    description: notes.join(' + '),
    mode: config.mode,
    rerank_degraded: rerankDegraded,
    ...(rerankFiltered > 0 ? { rerank_filtered: rerankFiltered } : {}),
  };
}

/**
 * Offline / background batch pre-indexing of active records into compact Float32 BLOB embeddings.
 */
export async function warmupEmbeddings(store, options = {}) {
  const startedAt = Date.now();
  const config = retrievalConfig({
    ...options,
    mode: options.mode ?? 'hybrid',
    embeddingBatchSize: options.embeddingBatchSize ?? (process.env.TEAM_EMBEDDING_BATCH_SIZE ? Number(process.env.TEAM_EMBEDDING_BATCH_SIZE) : 32),
  });
  ensureEmbeddingsTable(store.db);

  const sql = options.projectId
    ? `SELECT r.text FROM records r LEFT JOIN record_lifecycle l ON l.record_id=r.id WHERE r.project_id=? AND COALESCE(l.deleted,0)=0 ORDER BY r.recorded_at, r.id`
    : `SELECT r.text FROM records r LEFT JOIN record_lifecycle l ON l.record_id=r.id WHERE COALESCE(l.deleted,0)=0 ORDER BY r.recorded_at, r.id`;
  const rows = options.projectId
    ? store.db.prepare(sql).all(options.projectId)
    : store.db.prepare(sql).all();

  const uniqueTexts = [...new Set(rows.map(r => r.text))];
  const missingTexts = [];
  const chunkSize = 500;
  for (let i = 0; i < uniqueTexts.length; i += chunkSize) {
    const slice = uniqueTexts.slice(i, i + chunkSize);
    const keys = slice.map(t => embeddingCacheKey(config, t));
    const ph = keys.map(() => '?').join(',');
    const existing = new Set(
      store.db.prepare(`SELECT cache_key FROM embeddings WHERE cache_key IN (${ph})`).all(...keys).map(r => r.cache_key),
    );
    for (let j = 0; j < slice.length; j++) {
      if (!existing.has(keys[j])) missingTexts.push(slice[j]);
    }
  }

  const cached = uniqueTexts.length - missingTexts.length;
  if (options.dryRun || !missingTexts.length) {
    return {
      total: uniqueTexts.length,
      cached,
      pending: missingTexts.length,
      embedded: 0,
      dryRun: Boolean(options.dryRun),
      elapsedMs: Date.now() - startedAt,
    };
  }

  const batchSize = config.embeddingBatchSize;
  let embedded = 0;
  for (let i = 0; i < missingTexts.length; i += batchSize) {
    const batch = missingTexts.slice(i, i + batchSize);
    await embedTexts(store, batch, config);
    embedded += batch.length;
    options.onProgress?.({ done: cached + embedded, total: uniqueTexts.length, cached, embedded });
  }

  return {
    total: uniqueTexts.length,
    cached,
    pending: 0,
    embedded,
    dryRun: false,
    elapsedMs: Date.now() - startedAt,
  };
}

export async function retrieve(store, user, project, query, options = {}) {
  // Check permissions before consulting caches or making any external request.
  store.access(user, project);
  const epoch = store.db.prepare('SELECT value FROM record_epoch').get().value;
  const unchanged = () => {
    if (store.db.prepare('SELECT value FROM record_epoch').get().value !== epoch) {
      throw Object.assign(new Error('记录已变化，请重新检索'), { status: 409 });
    }
  };
  const config = retrievalConfig(options);
  const lexical = config.mode === 'vector' ? [] : store.search(user, project, query);
  const authorizedRows = config.mode !== 'bm25' ? store.records(user, project) : [];
  const result = await rankAuthorizedRecords(store, authorizedRows, lexical, query, { config, unchanged });
  unchanged();
  store.access(user, project);
  return result;
}
