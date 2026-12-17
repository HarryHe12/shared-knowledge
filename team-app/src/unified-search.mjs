import {createHash} from 'node:crypto';
import {terms} from './store.mjs';
import {retrievalConfig, cosine, fuse} from './retrieval.mjs';
import {anchoredLookup} from './query-policy.mjs';
import {normalizeTopicTags} from './tags.mjs';

const fail = (message, status = 400) => Object.assign(new Error(message), {status});

function parseSearchOptions(input = {}) {
  if (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 2000) {
    throw fail('query 须为 1—2000 字符');
  }
  const limit = input.limit ?? 15;
  const depth = input.depth ?? 1;
  if (!Number.isInteger(limit) || limit < 1 || limit > 40) throw fail('limit 须为 1—40');
  if (!Number.isInteger(depth) || depth < 0 || depth > 2) throw fail('depth 须为 0—2');
  const strategy = input.strategy ?? 'hybrid';
  if (!['hybrid', 'exact'].includes(strategy)) throw fail('strategy 须为 hybrid 或 exact');
  const topicMatch = input.topic_match ?? 'any';
  if (!['any', 'all'].includes(topicMatch)) throw fail('topic_match 须为 any 或 all');
  const topicTags = normalizeTopicTags(input.topic_tags);
  return {query: input.query.trim(), limit, depth, strategy, topicTags, topicMatch};
}

async function fetchJson(url, key, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', ...(key ? {Authorization: `Bearer ${key}`} : {})},
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`检索服务调用失败（HTTP ${response.status}）`);
  return response.json();
}

/**
 * Run lexical / vector / hybrid / rerank retrieval strictly over a pre-authorized record array.
 * Security invariant: no unauthorized record ever enters FTS, embedding, or rerank.
 */
async function retrieveOverAuthorized(store, authorizedRows, query, {accessScopeFingerprint, epochCheck, options = {}}) {
  const config = retrievalConfig(options);
  const byId = new Map(authorizedRows.map(r => [r.id, r]));
  const ids = authorizedRows.map(r => r.id);

  let lexical = [];
  if (config.mode !== 'vector' && ids.length) {
    const tokens = terms(query);
    if (tokens.length) {
      // Chunk IN clause safely if large corpus
      const hits = [];
      const chunkSize = 500;
      const ftsQuery = tokens.map(t => '"' + t + '"').join(' OR ');
      for (let i = 0; i < ids.length; i += chunkSize) {
        const chunk = ids.slice(i, i + chunkSize);
        const ph = chunk.map(() => '?').join(',');
        const rows = store.db.prepare(`
          SELECT r.id, bm25(record_search) AS score
          FROM record_search
          JOIN records r ON r.id = record_search.id
          WHERE record_search MATCH ? AND r.id IN (${ph})
          ORDER BY score
          LIMIT 40
        `).all(ftsQuery, ...chunk);
        hits.push(...rows);
      }
      hits.sort((a, b) => a.score - b.score || a.id.localeCompare(b.id));
      lexical = hits.slice(0, 40).map(h => byId.get(h.id)).filter(Boolean);
    }
  }

  const notes = config.mode === 'vector' ? [] : ['中文全文 BM25'];
  let hits = lexical;

  if (config.mode !== 'bm25' && authorizedRows.length) {
    store.db.exec('CREATE TABLE IF NOT EXISTS embeddings(cache_key TEXT PRIMARY KEY,vector TEXT NOT NULL)');
    const embed = async text => {
      const key = createHash('sha256')
        .update(JSON.stringify(['unified', accessScopeFingerprint, config.embeddingUrl, config.embeddingModel, text]))
        .digest('hex');
      const cached = store.db.prepare('SELECT vector FROM embeddings WHERE cache_key=?').get(key);
      if (cached) return JSON.parse(cached.vector);
      const result = await fetchJson(config.embeddingUrl, config.embeddingKey, {
        model: config.embeddingModel,
        input: text,
        encoding_format: 'float',
      });
      const vector = result.data?.[0]?.embedding;
      cosine(vector, vector);
      epochCheck();
      store.db.prepare('INSERT OR REPLACE INTO embeddings VALUES(?,?)').run(key, JSON.stringify(vector));
      return vector;
    };
    const q = await embed(query);
    const ranked = [];
    for (const record of authorizedRows) {
      const vector = await embed(record.text);
      ranked.push({...record, semantic_score: cosine(q, vector)});
    }
    ranked.sort((a, b) => b.semantic_score - a.semantic_score);
    hits = config.mode === 'vector' ? ranked.slice(0, 40) : fuse([lexical, ranked.slice(0, 40)]);
    notes.push(config.mode === 'vector' ? '向量' : '向量 + RRF');
  }

  if (config.mode === 'hybrid-rerank' && hits.length) {
    const candidates = hits.slice(0, 60);
    const result = await fetchJson(config.rerankUrl, config.rerankKey, {
      model: config.rerankModel,
      query,
      documents: candidates.map(r => r.text),
      top_n: Math.min(config.topK, candidates.length),
      return_documents: false,
    });
    if (!Array.isArray(result.results) || !result.results.length || result.results.some(r =>
      !Number.isInteger(r.index) || !candidates[r.index] || !Number.isFinite(r.relevance_score))) {
      throw new Error('无效 rerank 结果');
    }
    hits = [...new Set([...result.results].sort((a, b) => b.relevance_score - a.relevance_score).map(r => r.index))]
      .map(i => candidates[i]);
    notes.push('rerank');
  }

  return {hits: hits.slice(0, config.topK), description: notes.join(' + '), mode: config.mode};
}

function loadRecordsByIds(db, ids) {
  if (!ids.length) return [];
  const out = [];
  const chunkSize = 500;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const ph = chunk.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT r.*, u.name AS author, COALESCE(l.version, 1) AS version
      FROM records r
      JOIN users u ON u.id = r.author_id
      LEFT JOIN record_lifecycle l ON l.record_id = r.id
      WHERE r.id IN (${ph}) AND COALESCE(l.deleted, 0) = 0
    `).all(...chunk);
    out.push(...rows);
  }
  out.sort((a, b) =>
    String(a.occurred_at).localeCompare(String(b.occurred_at)) ||
    String(a.recorded_at).localeCompare(String(b.recorded_at)) ||
    String(a.id).localeCompare(String(b.id))
  );
  return out;
}

/**
 * Unified single-KB tag-filtered recall:
 * 1. Resolves caller's live authorized access tags (org-derived + custom grants).
 * 2. Intersects optional access_tags narrowing filter (403 if any requested tag is unauthorized).
 * 3. Pre-filters active records strictly by authorized access tags (+ optional topic_tags).
 * 4. Runs unified relevance ranking (BM25 / CurrentKnowledge / vector / rerank / exact anchors)
 *    across the single authorized candidate pool — no per-scope limit fragmentation.
 * 5. Re-checks live permissions & record_epoch after async operations before returning.
 */
export async function searchUnified(store, tags, user, input, {channel = null, readOnly = false, options = {}} = {}) {
  const {query, limit, depth, strategy, topicTags, topicMatch} = parseSearchOptions(input);
  const epochStmt = store.db.prepare('SELECT value FROM record_epoch');
  const beforeEpoch = epochStmt.get().value;
  const epochCheck = () => {
    if (epochStmt.get().value !== beforeEpoch) {
      throw fail('检索期间资料或权限发生变化，请重新查询', 409);
    }
  };

  // Step 1 & 2: Resolve live authorized access tags BEFORE touching any records
  const allAllowed = tags.userTags(user, {channel, readOnly});
  if (!allAllowed.length) throw fail('当前账号尚未开通任何知识标签权限', 403);

  const effectiveTags = input.access_tags !== undefined
    ? tags.resolveRequestedAccessTags(user, input.access_tags, {channel, readOnly, write: false})
    : allAllowed;
  const effectiveTagIds = effectiveTags.map(t => t.id);

  // Step 3: SQL pre-filter strictly by authorized access tags (+ optional topic_tags)
  const authorizedIds = tags.authorizedRecordIds(effectiveTagIds, {topicTags, topicMatch});
  const accessScopeFingerprint = [...effectiveTagIds].sort().join(',');

  let resultPayload;
  if (store.knowledge) {
    resultPayload = await store.knowledge.searchAuthorized(store, user, authorizedIds, {
      query,
      as_of: input.as_of,
    }, {
      limit,
      depth,
      strategy,
      options,
      accessScopeFingerprint,
      epochCheck,
    });
  } else {
    const authorizedRows = loadRecordsByIds(store.db, authorizedIds);
    const byId = new Map(authorizedRows.map(r => [r.id, r]));
    const retrievalResult = strategy === 'exact'
      ? {hits: [], mode: 'exact', description: '精确实体与引用'}
      : await retrieveOverAuthorized(store, authorizedRows, query, {
          accessScopeFingerprint,
          epochCheck,
          options: {...options, topK: limit},
        });

    // Run anchored lookup ONLY on pre-authorized records
    const sandboxedView = {
      records: () => authorizedRows,
    };
    const anchored = anchoredLookup(sandboxedView, user, '__authorized__', query, {depth, limit: 12});
    const mergedIds = [...new Set([...retrievalResult.hits, ...anchored.hits].map(r => r.id))];
    const matched = mergedIds.slice(0, limit).map(id => byId.get(id)).filter(Boolean);

    resultPayload = {
      records: matched,
      retrieval: {
        mode: retrievalResult.mode,
        description: retrievalResult.description,
        strategy,
        anchors: anchored.anchors,
        depth,
      },
      coverage: {
        total_records: authorizedRows.length,
        returned: matched.length,
        limit,
        truncated: mergedIds.length > limit,
        corpus_not_returned: Math.max(0, authorizedRows.length - matched.length),
        exhaustive: false,
      },
      meaning: '按当前账号权限标签统一召回候选证据；零命中不证明全库无记录。',
    };
  }

  // Step 5: Re-verify live permissions and record_epoch after async work
  const afterAllowed = tags.userTags(user, {channel, readOnly});
  const afterSet = new Set(afterAllowed.map(t => t.id));
  if (effectiveTagIds.some(id => !afterSet.has(id))) {
    throw fail('检索期间权限已发生变化，请重新查询', 403);
  }
  epochCheck();

  const tagMap = tags.recordTagsMap(resultPayload.records.map(r => r.id));
  const enrichedRecords = resultPayload.records.map(record => ({
    ...record,
    ...(tagMap.get(record.id) ?? {access_tags: [], topic_tags: []}),
  }));

  const scopeIds = effectiveTags.filter(t => t.scope_id).map(t => t.scope_id);
  const coverage = {
    ...resultPayload.coverage,
    access_tag_ids: effectiveTagIds,
    ...(scopeIds.length ? {scope_ids: scopeIds} : {}),
  };

  return {
    query,
    unified: true,
    filters: {
      access_tags: effectiveTags.map(t => ({id: t.id, name: t.name, kind: t.kind})),
      ...(topicTags.length ? {topic_tags: topicTags, topic_match: topicMatch} : {}),
    },
    records: enrichedRecords,
    retrieval: resultPayload.retrieval,
    coverage,
    meaning: resultPayload.meaning,
    results: [{
      query,
      records: enrichedRecords,
      retrieval: resultPayload.retrieval,
      coverage,
    }],
  };
}
