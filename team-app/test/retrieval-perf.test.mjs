import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.mjs';
import { Auth } from '../src/auth.mjs';
import { TagService } from '../src/tags.mjs';
import { searchUnified } from '../src/unified-search.mjs';
import {
  cosine,
  decodeVector,
  encodeVector,
  embeddingCacheKey,
  retrieve,
  warmupEmbeddings,
} from '../src/retrieval.mjs';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-ret-perf-'));
  const store = new Store(join(dir, 't.sqlite'));
  const user = store.user('测试人员', 'secret-token-for-retrieval-perf-test-1234');
  const project = store.project(user, '会议听记测试库');
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store, user, project };
}

test('Float32 BLOB 编码解码与旧版 JSON 向量格式向后兼容', () => {
  const blob = encodeVector([0.6, 0.8, 0, -0.5]);
  assert.ok(blob instanceof Uint8Array);
  assert.equal(blob.byteLength, 16);

  const decoded = decodeVector(blob);
  assert.ok(decoded instanceof Float32Array);
  assert.equal(decoded.length, 4);
  assert.ok(Math.abs(decoded[0] - 0.6) < 1e-6);
  assert.ok(Math.abs(cosine(decoded, [0.6, 0.8, 0, -0.5]) - 1) < 1e-6);

  // Legacy JSON text stored in SQLite
  const fromJson = decodeVector('[1, 0, 0]');
  assert.ok(fromJson instanceof Float32Array);
  assert.equal(cosine(fromJson, [1, 0, 0]), 1);
});

test('批量预热 Embedding 落盘 BLOB 并与 retrieve / searchUnified 共享缓存', async t => {
  const { store, project } = setup(t);
  const auth = new Auth(store, project);
  const admin = await auth.register(
    { name: '测试管理', email: 'admin@example.test', department: '研发', reason: 'test', password: 'password-123456' },
    true,
  );
  const tenant = auth.organization.manage(admin, { action: 'tenant', name: '测试餐饮集团' });
  auth.organization.manage(admin, { action: 'member', tenant_id: tenant.id, user_id: admin.id, role: 'owner' });
  const scope = auth.organization.manage(admin, { action: 'scope', tenant_id: tenant.id, level: 'staff', name: '会议听记库' });
  const user = { id: admin.id, name: admin.name };
  const tags = new TagService(store, auth);
  store.tags = tags;

  store.add(user, scope.id, { text: '周一例会：明确华东区外卖 ROI 提升方案' });
  store.add(user, scope.id, { text: '周二复盘：冷链配送损耗率下降 2.3 个百分点' });
  store.add(user, scope.id, { text: '周三评审：新品鲜奶吐司毛利测算通过' });

  const originalFetch = globalThis.fetch;
  const embedBatches = [];
  let rerankCalls = 0;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url === 'https://emb.local') {
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      embedBatches.push(inputs);
      return {
        ok: true,
        json: async () => ({
          data: inputs.map((text, index) => ({
            index,
            embedding: text.includes('冷链') ? [1, 0, 0] : text.includes('外卖') ? [0, 1, 0] : [0, 0, 1],
          })),
        }),
      };
    }
    if (url === 'https://rerank.local') {
      rerankCalls++;
      return {
        ok: true,
        json: async () => ({
          results: body.documents.map((doc, index) => ({
            index,
            relevance_score: doc.includes('冷链') ? 0.95 : doc.includes('外卖') ? 0.42 : 0.08,
          })),
        }),
      };
    }
    throw new Error(`unexpected url ${url}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const baseOpts = {
    embeddingUrl: 'https://emb.local',
    embeddingModel: 'qwen3-emb',
    rerankUrl: 'https://rerank.local',
    rerankModel: 'qwen3-rerank',
  };

  // 1. dry-run 不发起请求
  const dry = await warmupEmbeddings(store, { ...baseOpts, embeddingBatchSize: 2, dryRun: true });
  assert.equal(dry.total, 3);
  assert.equal(dry.pending, 3);
  assert.equal(dry.embedded, 0);
  assert.equal(embedBatches.length, 0);

  // 2. 实际批量预热（3 条按 batchSize=2 分 2 批）
  const warm = await warmupEmbeddings(store, { ...baseOpts, embeddingBatchSize: 2 });
  assert.equal(warm.total, 3);
  assert.equal(warm.embedded, 3);
  assert.equal(embedBatches.length, 2);
  assert.equal(embedBatches[0].length, 2);
  assert.equal(embedBatches[1].length, 1);

  // 验证 SQLite 中存的是二进制 Uint8Array BLOB 而非 JSON 字符串
  const sampleRow = store.db.prepare('SELECT vector FROM embeddings LIMIT 1').get();
  assert.ok(sampleRow.vector instanceof Uint8Array);
  assert.equal(sampleRow.vector.byteLength, 12); // 3 floats * 4 bytes

  // 3. 再次预热幂等跳过
  const warm2 = await warmupEmbeddings(store, { ...baseOpts, embeddingBatchSize: 2 });
  assert.equal(warm2.cached, 3);
  assert.equal(warm2.embedded, 0);
  assert.equal(embedBatches.length, 2);

  // 4. searchUnified 命中预热缓存（仅对 query 发 1 次 embedding，0 次文档 embedding）
  const unified = await searchUnified(store, tags, user, { query: '冷链配送损耗', limit: 5 }, {
    options: { ...baseOpts, mode: 'hybrid-rerank', rerankMinScore: 0.2 },
  });
  assert.equal(embedBatches.length, 3); // 仅多了 1 次 query embedding
  assert.equal(rerankCalls, 1);
  assert.equal(unified.records[0].text.includes('冷链'), true);
  assert.equal(unified.records.length, 2); // 0.08 分的被 rerankMinScore=0.2 过滤
  assert.equal(unified.retrieval.rerank_filtered, 1);
  assert.equal(unified.records[0].rerank_score, 0.95);
});

test('Rerank 服务异常时默认优雅降级到 RRF/BM25，显式关闭降级时抛错', async t => {
  const { store, user, project } = setup(t);
  store.add(user, project.id, { text: '美团外卖推广费环比上涨 18%' });
  store.add(user, project.id, { text: '饿了么满减活动复购率提升' });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url === 'https://emb.local') {
      return {
        ok: true,
        json: async () => ({
          data: [{ embedding: body.input.includes('美团') ? [1, 0] : [0, 1] }],
        }),
      };
    }
    return { ok: false, status: 503, json: async () => ({}) };
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const opts = {
    mode: 'hybrid-rerank',
    embeddingUrl: 'https://emb.local',
    embeddingModel: 'qwen3-emb',
    rerankUrl: 'https://rerank.local',
    rerankModel: 'qwen3-rerank',
  };

  // 默认 rerankFallback=true：优雅降级不报错
  const degraded = await retrieve(store, user, project.id, '美团外卖推广费', opts);
  assert.equal(degraded.rerank_degraded, true);
  assert.match(degraded.description, /rerank降级/);
  assert.equal(degraded.hits.length, 2);
  assert.match(degraded.hits[0].text, /美团外卖/);

  // 显式 rerankFallback=false：严格抛错
  await assert.rejects(
    retrieve(store, user, project.id, '美团外卖推广费', { ...opts, rerankFallback: false }),
    /HTTP 503/,
  );
});

test('旧版 JSON 缓存行可被无缝读取且记录撤回后清空内存与 SQLite 向量缓存', async t => {
  const { store, user, project } = setup(t);
  const rec = store.add(user, project.id, { text: '旧缓存兼容性验证文本' });

  const opts = {
    mode: 'vector',
    embeddingUrl: 'https://emb.local',
    embeddingModel: 'qwen3-emb',
  };
  store.db.exec('CREATE TABLE IF NOT EXISTS embeddings(cache_key TEXT PRIMARY KEY,vector TEXT NOT NULL)');
  store.db.prepare('INSERT INTO embeddings VALUES(?,?)').run(
    embeddingCacheKey(opts, '旧缓存兼容性验证文本'),
    JSON.stringify([1, 0]),
  );
  store.db.prepare('INSERT INTO embeddings VALUES(?,?)').run(
    embeddingCacheKey(opts, '兼容查询'),
    JSON.stringify([1, 0]),
  );

  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error('不应触发外呼');
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const res = await retrieve(store, user, project.id, '兼容查询', opts);
  assert.equal(fetchCalls, 0);
  assert.equal(res.hits.length, 1);
  assert.ok(store._embeddingMemCache?.size >= 2);

  // 撤回记录应同时清空 SQLite 与内存向量缓存
  store.withdraw(user, project.id, { id: rec.id, version: 1, reason: '清理测试' });
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM embeddings').get().n, 0);
  assert.equal(store._embeddingMemCache?.size ?? 0, 0);
});
