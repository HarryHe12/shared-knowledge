import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store, buildFtsQuery, terms } from '../src/store.mjs';
import { Auth } from '../src/auth.mjs';
import { TagService } from '../src/tags.mjs';
import { createKnowledgeServer } from '../src/http.mjs';
import { resolveEmbeddingPrecomputeConfig, retrieve } from '../src/retrieval.mjs';
import { createEmbeddingPrecomputer } from '../src/embedding-queue.mjs';
import { searchUnified } from '../src/unified-search.mjs';

function makeTempStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-async-emb-'));
  const file = join(dir, 'team.sqlite');
  const store = new Store(file);
  const user = store.user('测试员', 'synthetic-token-async-emb-0001');
  const project = store.project(user, '合成测试项目');
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, file, store, user, project };
}

function makeVectorResponse(inputs) {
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

test('异步预计算配置在 bm25 或未配置 embedding 时零开销静默跳过', () => {
  const saved = {
    mode: process.env.TEAM_RETRIEVAL_MODE,
    url: process.env.TEAM_EMBEDDING_URL,
    model: process.env.TEAM_EMBEDDING_MODEL,
    rerank: process.env.TEAM_RERANK_URL,
  };
  try {
    delete process.env.TEAM_RETRIEVAL_MODE;
    delete process.env.TEAM_EMBEDDING_URL;
    delete process.env.TEAM_EMBEDDING_MODEL;
    delete process.env.TEAM_RERANK_URL;

    assert.equal(resolveEmbeddingPrecomputeConfig(), null);
    assert.equal(resolveEmbeddingPrecomputeConfig(false), null);
    assert.equal(
      resolveEmbeddingPrecomputeConfig({ mode: 'bm25', embeddingUrl: 'https://emb.local', embeddingModel: 'm' }),
      null,
    );
    assert.equal(
      resolveEmbeddingPrecomputeConfig({ mode: 'hybrid', embeddingUrl: 'https://emb.local', embeddingModel: '' }),
      null,
    );
    const cfg = resolveEmbeddingPrecomputeConfig({
      mode: 'hybrid-rerank',
      embeddingUrl: 'https://emb.local',
      embeddingModel: 'm',
    });
    assert.ok(cfg);
    assert.equal(cfg.mode, 'hybrid-rerank');
    assert.equal(cfg.embeddingBatchSize, 32);

    process.env.TEAM_RETRIEVAL_MODE = 'bm25';
    process.env.TEAM_EMBEDDING_URL = 'https://emb.local';
    process.env.TEAM_EMBEDDING_MODEL = 'm';
    assert.equal(resolveEmbeddingPrecomputeConfig(), null);
  } finally {
    for (const [k, v] of Object.entries({
      TEAM_RETRIEVAL_MODE: saved.mode,
      TEAM_EMBEDDING_URL: saved.url,
      TEAM_EMBEDDING_MODEL: saved.model,
      TEAM_RERANK_URL: saved.rerank,
    })) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('写入与更正异步非阻塞预计算，支持批量合并、去重、限流与失败拦截', async t => {
  const { store, user, project } = makeTempStore(t);
  const originalFetch = globalThis.fetch;
  const batches = [];
  const callTimes = [];
  let activeCalls = 0;
  let maxConcurrent = 0;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://emb.local/v1/embeddings');
    activeCalls++;
    maxConcurrent = Math.max(maxConcurrent, activeCalls);
    callTimes.push(Date.now());
    const body = JSON.parse(init.body);
    const inputs = Array.isArray(body.input) ? body.input : [body.input];
    batches.push(inputs);
    await new Promise(r => setTimeout(r, 10));
    activeCalls--;
    return makeVectorResponse(inputs);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const precomputer = createEmbeddingPrecomputer(store, {
    mode: 'hybrid',
    embeddingUrl: 'https://emb.local/v1/embeddings',
    embeddingModel: 'emb-v1',
    embeddingBatchSize: 2,
    debounceMs: 25,
    minIntervalMs: 40,
  });
  store.setEmbeddingPrecomputer(precomputer);

  // 同步写入不会触发外呼（完全非阻塞）
  const r1 = store.add(user, project.id, { text: '一店冷链配送损耗分析', idempotency: 'k1' });
  store.add(user, project.id, { text: '一店冷链配送损耗分析', idempotency: 'k1' }); // 幂等重放不重复入队
  store.add(user, project.id, { text: '一店冷链配送损耗分析' }); // 相同文本去重
  store.add(user, project.id, { text: '二店外卖推广方案' });
  store.add(user, project.id, { text: '三店鲜奶吐司毛利复盘' });
  assert.equal(batches.length, 0);
  assert.equal(precomputer.stats().queued, 3);

  // 等待后台防抖定时器自动合并触发（验证 minIntervalMs 限流与单并发）
  const deadline = Date.now() + 2000;
  while (precomputer.stats().embedded < 3 && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 10));
  }
  await precomputer.flush();
  assert.equal(maxConcurrent, 1);
  assert.equal(batches.length, 2);
  assert.equal(batches[0].length, 2);
  assert.equal(batches[1].length, 1);
  assert.ok(callTimes[1] - callTimes[0] >= 30);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM embeddings').get().n, 3);
  const sample = store.db.prepare('SELECT vector FROM embeddings LIMIT 1').get();
  assert.ok(sample.vector instanceof Uint8Array);

  // retrieve 命中后台已预计算的 3 条文档向量（仅多出 1 次 query 外呼）
  const beforeInitialRetrieve = batches.length;
  const initialHit = await retrieve(store, user, project.id, '冷链配送', {
    mode: 'vector',
    embeddingUrl: 'https://emb.local/v1/embeddings',
    embeddingModel: 'emb-v1',
  });
  assert.equal(batches.length, beforeInitialRetrieve + 1);
  assert.deepEqual(batches.at(-1), ['冷链配送']);
  assert.equal(initialHit.hits[0].id, r1.id);

  // 版本冲突的更正不得入队
  const beforeBatches = batches.length;
  assert.throws(() => store.correct(user, project.id, { id: r1.id, version: 99, text: '冲突更正' }), { status: 409 });
  assert.equal(precomputer.stats().queued, 0);
  assert.equal(batches.length, beforeBatches);

  // 合法更正会清空旧缓存并异步预计算新文本
  store.correct(user, project.id, { id: r1.id, version: 1, text: '一店冷链损耗已降至2%' });
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM embeddings').get().n, 0);
  await precomputer.flush();
  assert.equal(batches.length, beforeBatches + 1);
  assert.deepEqual(batches.at(-1), ['一店冷链损耗已降至2%']);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM embeddings').get().n, 1);

  // 更正后的文本在 retrieve 时直接命中缓存，不会再次外呼
  const beforeCorrectedRetrieve = batches.length;
  const hit = await retrieve(store, user, project.id, '冷链损耗', {
    mode: 'vector',
    embeddingUrl: 'https://emb.local/v1/embeddings',
    embeddingModel: 'emb-v1',
  });
  const fetchedAfterCorrect = batches.slice(beforeCorrectedRetrieve).flat();
  assert.ok(!fetchedAfterCorrect.includes('一店冷链损耗已降至2%'));
  assert.ok(fetchedAfterCorrect.includes('冷链损耗'));
  assert.equal(hit.hits[0].id, r1.id);
});

test('预计算失败按指数退避重试并在超限后丢弃，日志不泄漏凭据或原文', async t => {
  const { store, user, project } = makeTempStore(t);
  let clock = 1000;
  let mode = 'http503';
  const warnings = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const inputs = Array.isArray(body.input) ? body.input : [body.input];
    if (mode === 'http503') {
      return {
        ok: false,
        status: 503,
        json: async () => ({ error: 'secret-key-xyz 机密正文内容' }),
      };
    }
    if (mode === 'network') {
      throw new Error('connect ECONNREFUSED secret-key-xyz 机密正文内容');
    }
    return makeVectorResponse(inputs);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const precomputer = createEmbeddingPrecomputer(store, {
    mode: 'hybrid',
    embeddingUrl: 'https://emb.local/v1/embeddings?token=secret-url-token',
    embeddingModel: 'emb-v1',
    embeddingKey: 'secret-key-xyz',
    debounceMs: 0,
    minIntervalMs: 0,
    maxRetries: 2,
    baseBackoffMs: 100,
    maxBackoffMs: 400,
    now: () => clock,
    logger: { warn: msg => warnings.push(msg) },
  });
  store.setEmbeddingPrecomputer(precomputer);

  store.add(user, project.id, { text: '包含敏感测试关键词的冷链记录' });
  await precomputer.flush();
  assert.equal(precomputer.stats().failed, 1);
  assert.equal(precomputer.stats().retries, 1);
  assert.equal(precomputer.stats().queued, 1);
  // 未到退避时间前 flush 不会立即重试
  await precomputer.flush();
  assert.equal(precomputer.stats().batches, 1);

  // 第 1 次退避 100ms 后模拟非 HTTP 网络异常
  clock += 100;
  mode = 'network';
  await precomputer.flush();
  assert.equal(precomputer.stats().failed, 2);
  assert.equal(precomputer.stats().retries, 2);

  // 第 2 次退避 200ms 后仍失败 -> 达到 maxRetries 丢弃
  clock += 200;
  mode = 'http503';
  await precomputer.flush();
  assert.equal(precomputer.stats().dropped, 1);
  assert.equal(precomputer.stats().queued, 0);

  // 确认所有日志都不包含凭据、URL 或正文
  const joined = warnings.join('\n');
  assert.match(joined, /HTTP 503/);
  assert.ok(!joined.includes('secret-key-xyz'));
  assert.ok(!joined.includes('secret-url-token'));
  assert.ok(!joined.includes('包含敏感测试关键词'));

  // 新记录在服务恢复后正常预计算
  mode = 'ok';
  store.add(user, project.id, { text: '恢复后的冷链配送记录' });
  await precomputer.flush();
  assert.equal(precomputer.stats().embedded, 1);
});

test('并发撤回/删除时在途预计算结果不会回填已失效记录，保留有效记录向量', async t => {
  const { store, user, project } = makeTempStore(t);
  let releaseFetch;
  const fetchStarted = new Promise(resolve => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      resolve(inputs);
      await new Promise(r => { releaseFetch = r; });
      return makeVectorResponse(inputs);
    };
    t.after(() => {
      globalThis.fetch = originalFetch;
    });
  });

  const precomputer = createEmbeddingPrecomputer(store, {
    mode: 'hybrid',
    embeddingUrl: 'https://emb.local/v1/embeddings',
    embeddingModel: 'emb-v1',
    embeddingBatchSize: 10,
    debounceMs: 0,
    minIntervalMs: 0,
  });
  store.setEmbeddingPrecomputer(precomputer);

  const purged = store.add(user, project.id, { text: '即将彻底删除的秘密冷链价格' });
  store.add(user, project.id, { text: '保留有效的外卖推广记录' });
  const flushPromise = precomputer.flush();
  await fetchStarted;

  // 在途期间彻底删除第一条记录
  store.purge(user, project.id, { id: purged.id, version: 1 });
  releaseFetch();
  await flushPromise;

  // 仅保留有效记录的向量被写入
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM embeddings').get().n, 1);
  assert.equal(precomputer.stats().embedded, 1);
});

test('队列超限保护与进程退出时优雅停止（取消定时器并中止在途请求）', async t => {
  const { store, user, project } = makeTempStore(t);
  let aborted = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      aborted = true;
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    });
  });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const precomputer = createEmbeddingPrecomputer(store, {
    mode: 'hybrid',
    embeddingUrl: 'https://emb.local/v1/embeddings',
    embeddingModel: 'emb-v1',
    maxQueueSize: 2,
    debounceMs: 0,
    minIntervalMs: 0,
  });
  store.setEmbeddingPrecomputer(precomputer);

  // 验证队列上限（用 enqueue 直接填充，前 2 条入队，第 3 条丢弃）
  const rA = store.add(user, project.id, { text: '记录甲' });
  assert.ok(rA.id);
  assert.equal(precomputer.enqueue('记录乙'), true);
  assert.equal(precomputer.enqueue('记录丙'), false);
  assert.equal(precomputer.stats().dropped, 1);

  const flushing = precomputer.flush();
  await new Promise(r => setTimeout(r, 15));
  await precomputer.stop();
  await flushing;
  assert.equal(aborted, true);
  assert.equal(precomputer.stats().queued, 0);
  assert.equal(precomputer.stats().inFlight, 0);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM embeddings').get().n, 0);
  // 停止后 enqueue 直接静默跳过
  assert.equal(precomputer.enqueue('记录丁'), false);
});

test('HTTP 文档分段导入触发批量异步预计算并在检索时复用缓存', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-http-async-emb-'));
  const store = new Store(join(dir, 'team.sqlite'));
  const defaultProject = store.defaultProject();
  const auth = new Auth(store, defaultProject);
  const admin = await auth.register(
    { name: '管理', email: 'admin@example.test', department: '研发', reason: 'test', password: 'password-123456' },
    true,
  );
  const tenant = auth.organization.manage(admin, { action: 'tenant', name: '测试集团' });
  auth.organization.manage(admin, { action: 'member', tenant_id: tenant.id, user_id: admin.id, role: 'owner' });
  const scope = auth.organization.manage(admin, { action: 'scope', tenant_id: tenant.id, level: 'staff', name: '研发库' });
  const token = auth.session(admin.id, 'test').token;

  const originalFetch = globalThis.fetch;
  const embBatches = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://emb.local')) {
      const body = JSON.parse(init.body);
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      embBatches.push(inputs);
      return makeVectorResponse(inputs);
    }
    return originalFetch(url, init);
  };

  const server = createKnowledgeServer(store, async () => '{"facts":[]}', defaultProject, {
    authRequired: true,
    embeddingPrecompute: {
      mode: 'hybrid',
      embeddingUrl: 'https://emb.local/v1/embeddings',
      embeddingModel: 'emb-v1',
      embeddingBatchSize: 16,
      debounceMs: 20,
      minIntervalMs: 0,
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  t.after(async () => {
    await server.stopEmbeddingWorker?.();
    await new Promise(resolve => server.close(resolve));
    globalThis.fetch = originalFetch;
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const res = await fetch(`http://127.0.0.1:${port}/api/v1/documents/import`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scope_id: scope.id,
      idempotency_key: 'doc-import-1',
      chunks: ['第一节：冷链配送规范说明', '第二节：外卖包装 SOP 指南', '第三节：鲜奶吐司毛利核算'],
    }),
  });
  assert.equal(res.status, 200);
  const imported = await res.json();
  assert.equal(imported.created_count, 3);

  await store._embeddingPrecomputer.flush();
  assert.equal(embBatches.length, 1);
  assert.equal(embBatches[0].length, 3);

  // 统一检索直接复用缓存（只对 query 请求 1 次 embedding）
  const beforeSearch = embBatches.length;
  const user = { id: admin.id, name: admin.name };
  const tags = store.tags ?? new TagService(store, auth);
  const searchRes = await searchUnified(store, tags, user, { query: '冷链配送规范', limit: 5 }, {
    options: { mode: 'hybrid', embeddingUrl: 'https://emb.local/v1/embeddings', embeddingModel: 'emb-v1' },
  });
  assert.equal(embBatches.length, beforeSearch + 1);
  assert.deepEqual(embBatches.at(-1), ['冷链配送规范']);
  assert.match(searchRes.records[0].text, /冷链配送规范/);

  // bm25 模式传入 embeddingPrecompute: false 时不挂载预计算器
  const store2 = new Store(join(dir, 'bm25.sqlite'));
  const srv2 = createKnowledgeServer(store2, async () => '{}', store2.defaultProject(), {
    authRequired: true,
    embeddingPrecompute: false,
  });
  assert.equal(store2._embeddingPrecomputer, null);
  assert.equal(srv2.stopEmbeddingWorker, undefined);
  srv2.close();
  store2.close();
});

test('中文分词与 FTS5 查询增强：长词切分、停用词降噪、中英混排与旧索引自动重建', t => {
  const { store, user, project, file } = makeTempStore(t);
  const other = store.user('访客', 'synthetic-token-other-0002');

  // 停用词/语气词/标点过滤
  assert.deepEqual(terms('？'), []);
  assert.deepEqual(terms('是什么啊？'), []);
  assert.deepEqual(terms('怎么样呢？'), []);
  assert.equal(buildFtsQuery('？'), '');
  assert.equal(buildFtsQuery('是什么啊？'), '');

  // 介词前缀业务词不被破坏
  assert.ok(terms('对接方案').includes('对接'));
  assert.ok(terms('对账单核对').includes('对账'));
  assert.ok(terms('对标竞品').includes('对标'));
  assert.ok(terms('到店自提').includes('到店'));
  assert.ok(terms('现在卡在哪').includes('卡'));

  // 混合标识与 FTS5 特殊字符安全
  assert.ok(terms('如何配置TEAM_EMBEDDING_URL环境变量').includes('embedding'));
  assert.ok(terms('API接口v2.1鉴权失败').includes('v2.1'));
  assert.ok(terms('API接口v2.1鉴权失败').includes('v2'));
  assert.ok(terms('API接口v2.1鉴权失败').includes('鉴权'));
  assert.doesNotThrow(() => buildFtsQuery('a"b NEAR NOT AND OR foo:bar """'));
  // 超长查询令牌数封顶 64
  const longQuery = Array.from({ length: 100 }, (_, i) => `tok${i}`).join(' ');
  assert.equal(buildFtsQuery(longQuery).split(' OR ').length, 64);

  // 中文召回提升 + 降噪 + 权限前置隔离
  store.add(user, project.id, { text: '一店冷柜维修完成，更换压缩机' });
  store.add(user, project.id, { text: '冷饮机清洗完成，注意保持冷水供应' });
  store.add(user, project.id, { text: '冷链配送损耗率下降2.3个百分点' });
  store.add(user, project.id, { text: '门店员工考勤制度更新' });
  store.add(user, project.id, { text: '新品鲜奶吐司毛利测算通过' });
  store.add(user, project.id, { text: '为什么我今天的心情有点不好啊，随便聊聊' });
  store.add(user, project.id, { text: 'API接口v2.1鉴权失败，排查TEAM_EMBEDDING_URL环境变量' });

  // 长词子词召回
  assert.equal(store.search(user, project.id, '损耗').length, 1);
  assert.match(store.search(user, project.id, '损耗')[0].text, /损耗率/);
  assert.equal(store.search(user, project.id, '店员考勤').length, 1);
  assert.match(store.search(user, project.id, '店员考勤')[0].text, /门店员工考勤/);

  // 停用词与单字拆分假阳性消除
  const lossHits = store.search(user, project.id, '冷链配送损耗率');
  assert.equal(lossHits.length, 1);
  assert.match(lossHits[0].text, /冷链配送损耗率/);

  const marginHits = store.search(user, project.id, '鲜奶吐司毛利是多少啊');
  assert.equal(marginHits.length, 1);
  assert.match(marginHits[0].text, /鲜奶吐司毛利/);

  const envHits = store.search(user, project.id, '怎么配置embedding');
  assert.equal(envHits.length, 1);
  assert.match(envHits[0].text, /TEAM_EMBEDDING_URL/);

  // 未授权用户仍被 403 拦截
  assert.throws(() => store.search(other, project.id, '损耗'), { status: 403 });

  // 模拟旧版 v1 索引缺失 bigram（仅保留旧空格分词）时重新打开 Store 自动升级重建
  const legacyRaw = new DatabaseSync(file);
  legacyRaw.exec("DELETE FROM service_settings WHERE key='record_search_version'");
  legacyRaw.exec('DELETE FROM record_search');
  const firstRec = legacyRaw.prepare("SELECT id FROM records WHERE text LIKE '%损耗率%'").get();
  legacyRaw.prepare('INSERT INTO record_search VALUES(?,?)').run(firstRec.id, '冷 链 配送 损耗率');
  legacyRaw.close();

  const reopened = new Store(file);
  try {
    const upgraded = reopened.search(user, project.id, '损耗');
    assert.equal(upgraded.length, 1);
    assert.match(upgraded[0].text, /损耗率/);
    const ver = reopened.db.prepare("SELECT value FROM service_settings WHERE key='record_search_version'").get();
    assert.equal(ver?.value, '2');
  } finally {
    reopened.close();
  }
});
