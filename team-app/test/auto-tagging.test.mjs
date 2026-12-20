import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Store} from '../src/store.mjs';
import {Auth} from '../src/auth.mjs';
import {createKnowledgeServer} from '../src/http.mjs';
import {heuristicTopicTags, heuristicConsolidation} from '../src/auto-tagging.mjs';

async function setupEnv({autoTopicTags = false, model} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-auto-tag-'));
  const dbPath = join(dir, 'team.sqlite');
  const store = new Store(dbPath);
  const defaultProject = store.defaultProject();
  const auth = new Auth(store, defaultProject);

  const admin = await auth.register({name: '平台管理', email: 'admin@example.test', department: 'IT', reason: 'init', password: 'password-123456'}, true);
  const ownerA = await auth.register({name: '甲公司老板', email: 'ownera@example.test', department: '总部', reason: 'owner', password: 'password-123456'});
  const staffA = await auth.register({name: '甲公司店员', email: 'staffa@example.test', department: '门店', reason: 'staff', password: 'password-123456'});
  const ownerB = await auth.register({name: '乙公司老板', email: 'ownerb@example.test', department: '总部', reason: 'owner', password: 'password-123456'});
  for (const u of [ownerA, staffA, ownerB]) {
    auth.manage(admin, {action: 'review', id: u.id, status: 'approved', note: 'ok'});
  }

  const tenantA = auth.organization.manage(admin, {action: 'tenant', name: '甲餐饮公司'});
  auth.organization.manage(admin, {action: 'member', tenant_id: tenantA.id, user_id: ownerA.id, role: 'owner'});
  auth.organization.manage(ownerA, {action: 'member', tenant_id: tenantA.id, user_id: staffA.id, role: 'member'});
  const brandA = auth.organization.manage(ownerA, {action: 'brand', tenant_id: tenantA.id, name: '甲品牌'});
  const storeA1 = auth.organization.manage(ownerA, {action: 'store', tenant_id: tenantA.id, brand_id: brandA.id, name: '朝阳一店'});
  const scopeA1 = auth.organization.manage(ownerA, {action: 'scope', tenant_id: tenantA.id, store_id: storeA1.id, level: 'staff', name: '朝阳一店 · 员工协作'});
  auth.organization.manage(ownerA, {action: 'assignment', tenant_id: tenantA.id, user_id: staffA.id, brand_id: brandA.id, store_id: storeA1.id, role: 'staff'});

  const tenantB = auth.organization.manage(admin, {action: 'tenant', name: '乙科技公司'});
  auth.organization.manage(admin, {action: 'member', tenant_id: tenantB.id, user_id: ownerB.id, role: 'owner'});
  const scopeB = auth.organization.manage(ownerB, {action: 'scope', tenant_id: tenantB.id, level: 'staff', name: '乙公司公共'});

  const server = createKnowledgeServer(store, model ?? (async () => '{"items":[]}'), defaultProject, {
    authRequired: true,
    autoTopicTags,
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const tokens = {
    admin: auth.session(admin.id, 'test').token,
    ownerA: auth.session(ownerA.id, 'test').token,
    staffA: auth.session(staffA.id, 'test').token,
    ownerB: auth.session(ownerB.id, 'test').token,
  };

  async function api(path, body, token) {
    const res = await fetch(`${baseUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token ? {Authorization: `Bearer ${token}`} : {}),
        ...(body === undefined ? {} : {'Content-Type': 'application/json'}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {status: res.status, data: await res.json()};
  }

  async function close() {
    await server.stopKnowledgeWorkers?.();
    await new Promise(resolve => server.close(resolve));
    store.close();
    rmSync(dir, {recursive: true, force: true});
  }

  return {dir, dbPath, store, auth, tenantA, tenantB, scopeA1, scopeB, tokens, api, close};
}

test('heuristicTopicTags and heuristicConsolidation classify and merge synonyms locally', () => {
  const t1 = heuristicTopicTags('冷柜压缩机异响，已联系售后报修，明日上午维修', [{tag: '设备维修', record_count: 5}]);
  assert.ok(t1.includes('设备维修'));

  const t2 = heuristicTopicTags('本周门店营业额环比提升 12%，客单价 48 元', []);
  assert.ok(t2.includes('经营数据'));

  const merges = heuristicConsolidation([
    {tag: '客诉处理', record_count: 6},
    {tag: '客诉', record_count: 2},
    {tag: '客户投诉', record_count: 1},
    {tag: '设备维修', record_count: 4},
  ]);
  assert.equal(merges.length, 1);
  assert.equal(merges[0].canonical, '客诉处理');
  assert.deepEqual([...merges[0].aliases].sort(), ['客诉', '客户投诉'].sort());
});

test('background auto-tagging respects manual tags, filters scope names, and retags on correction', async () => {
  const seenPrompts = [];
  const fakeModel = async (system, input) => {
    seenPrompts.push({system, input});
    if (system.includes('自动归类助手')) {
      return JSON.stringify({
        items: input.records.map(r => {
          if (r.text.includes('冷柜')) return {id: r.id, topic_tags: ['朝阳一店 · 员工协作', '设备维修']};
          if (r.text.includes('退款')) return {id: r.id, topic_tags: ['客诉处理']};
          return {id: r.id, topic_tags: ['制度SOP']};
        }),
      });
    }
    return JSON.stringify({merges: []});
  };

  const env = await setupEnv({autoTopicTags: false, model: fakeModel});
  try {
    // 1. Save a record with manual topic_tags -> locked as manual.
    const manualRes = await env.api('/api/v1/records', {
      text: '新员工入职培训手册 v2，涵盖前厅礼仪与收银操作规范',
      topic_tags: ['自定义手册'],
      idempotency_key: 'auto-tag-manual-1',
    }, env.tokens.staffA);
    assert.equal(manualRes.status, 200);

    // 2. Save a record without topic_tags -> pending auto-tag.
    const autoRes = await env.api('/api/v1/records', {
      text: '二号冷柜制冷异常，已联系维修师傅明天上午更换温控器',
      idempotency_key: 'auto-tag-auto-1',
    }, env.tokens.staffA);
    assert.equal(autoRes.status, 200);

    // Run one batch of auto-tagger.
    const processed = await env.store.autoTagger.runOnce(fakeModel);
    assert.equal(processed, 1);

    // Manual record must remain untouched.
    const tagsMap = env.store.tags.recordTagsMap([manualRes.data.id, autoRes.data.id]);
    assert.deepEqual(tagsMap.get(manualRes.data.id).topic_tags, ['自定义手册']);
    // Auto record must get '设备维修' and strip out scope/access-tag echo '朝阳一店 · 员工协作'.
    assert.deepEqual(tagsMap.get(autoRes.data.id).topic_tags, ['设备维修']);

    // Existing manual tag from tenantA must be passed to model vocabulary.
    assert.ok(seenPrompts[0].input.existing_tags.some(t => t.tag === '自定义手册'));

    // 3. Correcting an auto-tagged record re-enqueues it and updates topic_tags.
    const corrRes = await env.api('/api/v1/correct', {
      id: autoRes.data.id,
      version: 1,
      text: '顾客因出餐慢要求退款，店长已致歉并按标准赔付',
    }, env.tokens.staffA);
    assert.equal(corrRes.status, 200);

    const reprocessed = await env.store.autoTagger.runOnce(fakeModel);
    assert.equal(reprocessed, 1);
    assert.deepEqual(env.store.tags.recordTagsMap([autoRes.data.id]).get(autoRes.data.id).topic_tags, ['客诉处理']);

    // 4. Manual retag to empty locks the record so auto-tagger never overwrites it again.
    const clearRes = await env.api('/api/v1/records/tags', {
      id: autoRes.data.id,
      topic_tags: [],
    }, env.tokens.staffA);
    assert.equal(clearRes.status, 200);
    assert.deepEqual(clearRes.data.topic_tags, []);
    assert.equal(await env.store.autoTagger.runOnce(fakeModel), 0);
  } finally {
    await env.close();
  }
});

test('auto-cluster API enforces ACL, isolates tenants, supports dry-run and apply, and updates unified recall', async () => {
  const vocabSeenByTenant = [];
  const fakeModel = async (system, input) => {
    if (system.includes('自动归类助手')) {
      vocabSeenByTenant.push(input.existing_tags.map(t => t.tag));
      return JSON.stringify({
        items: input.records.map(r => ({
          id: r.id,
          topic_tags: r.text.includes('差评') ? ['客诉处理'] : ['设备维修'],
        })),
      });
    }
    if (system.includes('标签聚类整理助手')) {
      return JSON.stringify({
        merges: [
          {canonical: '客诉处理', aliases: ['客诉', '客户投诉'], reason: '同属客户投诉处理'},
        ],
      });
    }
    return '{}';
  };

  const env = await setupEnv({autoTopicTags: false, model: fakeModel});
  try {
    // Seed fragmented tags in Tenant A + untagged record + same alias in Tenant B.
    const a1 = await env.api('/api/v1/records', {
      text: '周末高峰期出餐超时引发顾客投诉，已赠送甜品券安抚',
      topic_tags: ['客诉'],
      idempotency_key: 'cluster-a1',
    }, env.tokens.ownerA);
    const a2 = await env.api('/api/v1/records', {
      text: '外卖漏放餐具收到客户投诉，已补发并退款',
      topic_tags: ['客户投诉'],
      idempotency_key: 'cluster-a2',
    }, env.tokens.ownerA);
    const a3 = await env.api('/api/v1/records', {
      text: '美团收到一条关于汤底偏咸的差评，店长已回访致歉',
      idempotency_key: 'cluster-a3',
    }, env.tokens.ownerA);
    const b1 = await env.api('/api/v1/records', {
      text: '乙公司内部独有标签记录，绝不可泄露到甲公司',
      topic_tags: ['客诉', '乙公司机密词表'],
      idempotency_key: 'cluster-b1',
    }, env.tokens.ownerB);
    assert.equal(a1.status, 200);
    assert.equal(a2.status, 200);
    assert.equal(a3.status, 200);
    assert.equal(b1.status, 200);

    // Regular staff cannot access admin auto-status or auto-cluster.
    assert.equal((await env.api('/api/v1/admin/tags/auto-status', undefined, env.tokens.staffA)).status, 403);
    assert.equal((await env.api('/api/v1/admin/tags/auto-cluster', {dry_run: true}, env.tokens.staffA)).status, 403);

    // Owner A checks auto-status without specifying tenant_id (auto-resolved to Tenant A).
    const statusRes = await env.api('/api/v1/admin/tags/auto-status', undefined, env.tokens.ownerA);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.tenant_id, env.tenantA.id);
    assert.equal(statusRes.data.untagged_records, 1);

    // Dry-run previews backfill + merge without modifying DB.
    const dryRes = await env.api('/api/v1/admin/tags/auto-cluster', {dry_run: true}, env.tokens.ownerA);
    assert.equal(dryRes.status, 200);
    assert.equal(dryRes.data.dry_run, true);
    assert.equal(dryRes.data.tagged_count, 1);
    assert.equal(dryRes.data.merges.length, 1);
    assert.equal(dryRes.data.merges[0].canonical, '客诉处理');
    // Tenant B vocabulary must never leak into Tenant A model prompt.
    assert.ok(!vocabSeenByTenant.flat().includes('乙公司机密词表'));
    // DB still unchanged after dry-run.
    assert.deepEqual(env.store.tags.recordTagsMap([a3.data.id]).get(a3.data.id).topic_tags, []);

    // Apply commits backfill + merge atomically for Tenant A only.
    const applyRes = await env.api('/api/v1/admin/tags/auto-cluster', {dry_run: false}, env.tokens.ownerA);
    assert.equal(applyRes.status, 200);
    assert.equal(applyRes.data.dry_run, false);
    assert.equal(applyRes.data.tagged_count, 1);
    assert.equal(applyRes.data.merged_records, 2);

    // Unified search by canonical topic_tag now recalls all 3 Tenant A records!
    const searchRes = await env.api('/api/v1/search', {
      query: '顾客 投诉 差评 致歉',
      topic_tags: ['客诉处理'],
    }, env.tokens.ownerA);
    assert.equal(searchRes.status, 200);
    const ids = new Set(searchRes.data.records.map(r => r.id));
    assert.ok(ids.has(a1.data.id));
    assert.ok(ids.has(a2.data.id));
    assert.ok(ids.has(a3.data.id));
    assert.ok(!ids.has(b1.data.id));

    // Tenant B's own '客诉' tag must remain completely untouched.
    assert.deepEqual(env.store.tags.recordTagsMap([b1.data.id]).get(b1.data.id).topic_tags, ['乙公司机密词表', '客诉']);
  } finally {
    await env.close();
  }
});

test('cluster-topic-tags.mjs CLI supports dry-run and --apply in offline heuristic mode', async () => {
  const env = await setupEnv({autoTopicTags: false});
  try {
    const r1 = await env.api('/api/v1/records', {
      text: '制冰机故障漏水，已通知设备维修师傅今天下午处理',
      idempotency_key: 'cli-r1',
    }, env.tokens.ownerA);
    const r2 = await env.api('/api/v1/records', {
      text: '今日营业额突破 8 万元，客单价 52 元',
      idempotency_key: 'cli-r2',
    }, env.tokens.ownerA);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);

    const cliPath = fileURLToPath(new URL('../scripts/cluster-topic-tags.mjs', import.meta.url));
    // Dry-run via CLI
    const dryOut = execFileSync(process.execPath, [
      cliPath,
      '--db', env.dbPath,
      '--tenant', env.tenantA.id,
      '--mode', 'heuristic',
    ], {encoding: 'utf8'});
    const dryJson = JSON.parse(dryOut);
    assert.equal(dryJson.apply, false);
    assert.equal(dryJson.reports[0].tagged_count, 2);
    assert.deepEqual(env.store.tags.recordTagsMap([r1.data.id]).get(r1.data.id).topic_tags, []);

    // Apply via CLI
    const applyOut = execFileSync(process.execPath, [
      cliPath,
      '--db', env.dbPath,
      '--tenant', env.tenantA.id,
      '--mode', 'heuristic',
      '--apply',
    ], {encoding: 'utf8'});
    const applyJson = JSON.parse(applyOut);
    assert.equal(applyJson.apply, true);
    assert.equal(applyJson.reports[0].tagged_count, 2);
    assert.ok(env.store.tags.recordTagsMap([r1.data.id]).get(r1.data.id).topic_tags.includes('设备维修'));
    assert.ok(env.store.tags.recordTagsMap([r2.data.id]).get(r2.data.id).topic_tags.includes('经营数据'));
  } finally {
    await env.close();
  }
});
