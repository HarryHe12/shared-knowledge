import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {Store, contentFingerprint, normalizeContentForHash} from '../src/store.mjs';
import {Auth} from '../src/auth.mjs';
import {createKnowledgeServer} from '../src/http.mjs';
import {issueMcpToken} from '../src/mcp.mjs';
import {parseUploadedDocument, splitDocumentChunks} from '../src/document-import.mjs';

async function setupDedupEnv(t) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-backend-dedup-'));
  const dbFile = join(dir, 'team.sqlite');
  const store = new Store(dbFile);
  const defaultProject = store.defaultProject();
  const auth = new Auth(store, defaultProject);

  const admin = await auth.register({
    name: '管理员',
    email: 'admin@example.test',
    department: '管理',
    reason: 'init',
    password: 'AdminPassword123!',
  }, true);
  const owner = await auth.register({
    name: '负责人',
    email: 'owner@example.test',
    department: '总部',
    reason: 'owner',
    password: 'OwnerPassword123!',
  });
  const writerA = await auth.register({
    name: '店长甲',
    email: 'writera@example.test',
    department: '运营',
    reason: 'writerA',
    password: 'WriterAPassword123!',
  });
  const writerB = await auth.register({
    name: '店长乙',
    email: 'writerb@example.test',
    department: '运营',
    reason: 'writerB',
    password: 'WriterBPassword123!',
  });
  const reader = await auth.register({
    name: '只读员',
    email: 'reader@example.test',
    department: '门店',
    reason: 'reader',
    password: 'ReaderPassword123!',
  });

  for (const u of [owner, writerA, writerB, reader]) {
    auth.manage(admin, {action: 'review', id: u.id, status: 'approved', note: 'ok'});
  }

  const tenant = auth.organization.manage(admin, {action: 'tenant', name: '测试集团'});
  auth.organization.manage(admin, {action: 'member', tenant_id: tenant.id, user_id: owner.id, role: 'owner'});
  for (const u of [writerA, writerB, reader]) {
    auth.organization.manage(owner, {action: 'member', tenant_id: tenant.id, user_id: u.id, role: 'member'});
  }

  const brand = auth.organization.manage(owner, {action: 'brand', tenant_id: tenant.id, name: '主品牌'});
  const store1 = auth.organization.manage(owner, {action: 'store', tenant_id: tenant.id, brand_id: brand.id, name: '一店'});
  const store2 = auth.organization.manage(owner, {action: 'store', tenant_id: tenant.id, brand_id: brand.id, name: '二店'});

  const scopeA = auth.organization.manage(owner, {action: 'scope', tenant_id: tenant.id, store_id: store1.id, level: 'staff', name: '一店资料'});
  const scopeB = auth.organization.manage(owner, {action: 'scope', tenant_id: tenant.id, store_id: store2.id, level: 'staff', name: '二店资料'});

  auth.organization.manage(owner, {action: 'assignment', tenant_id: tenant.id, user_id: writerA.id, brand_id: brand.id, store_id: store1.id, role: 'staff'});
  auth.organization.manage(owner, {action: 'assignment', tenant_id: tenant.id, user_id: writerB.id, brand_id: brand.id, store_id: store1.id, role: 'staff'});
  auth.organization.manage(owner, {action: 'assignment', tenant_id: tenant.id, user_id: writerA.id, brand_id: brand.id, store_id: store2.id, role: 'staff'});

  // Legacy scope grant for reader (read-only) via separate non-org scope
  auth.manage(admin, {action: 'scope', name: '公共SOP'});
  const sopScope = auth.overview(admin).scopes.find(s => s.name === '公共SOP');
  auth.manage(admin, {action: 'grant', id: writerA.id, scope: sopScope.id, role: 'writer'});
  auth.manage(admin, {action: 'grant', id: writerB.id, scope: sopScope.id, role: 'writer'});
  auth.manage(admin, {action: 'grant', id: reader.id, scope: sopScope.id, role: 'reader'});

  const server = createKnowledgeServer(store, async () => '{"facts":[]}', defaultProject, {authRequired: true});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const tokens = {
    admin: auth.session(admin.id, 'test').token,
    owner: auth.session(owner.id, 'test').token,
    writerA: auth.session(writerA.id, 'test').token,
    writerB: auth.session(writerB.id, 'test').token,
    reader: auth.session(reader.id, 'test').token,
  };

  async function api(path, body, token, method = body === undefined ? 'GET' : 'POST') {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(token ? {Authorization: `Bearer ${token}`} : {}),
        ...(body === undefined ? {} : {'Content-Type': 'application/json'}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {status: res.status, data: await res.json()};
  }

  async function mcp(token, name, args, id = 1) {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
      body: JSON.stringify({jsonrpc: '2.0', id, method: 'tools/call', params: {name, arguments: args}}),
    });
    const json = await res.json();
    return {
      status: res.status,
      payload: json.result?.content?.[0]?.text && !json.result.isError ? JSON.parse(json.result.content[0].text) : null,
      isError: Boolean(json.result?.isError),
      errorText: json.result?.isError ? json.result.content[0].text : json.error?.message,
    };
  }

  // Create custom access tags rd & finance
  await api('/api/v1/admin/tags', {action: 'tag', tenant_id: tenant.id, id: 'rd', name: '研发', sensitive: false}, tokens.owner);
  await api('/api/v1/admin/tags', {action: 'tag', tenant_id: tenant.id, id: 'finance', name: '财务', sensitive: false}, tokens.owner);
  await api('/api/v1/admin/tags', {action: 'grant', tenant_id: tenant.id, tag_id: 'rd', user_id: writerA.id, role: 'writer'}, tokens.owner);
  await api('/api/v1/admin/tags', {action: 'grant', tenant_id: tenant.id, tag_id: 'rd', user_id: writerB.id, role: 'writer'}, tokens.owner);
  await api('/api/v1/admin/tags', {action: 'grant', tenant_id: tenant.id, tag_id: 'rd', user_id: reader.id, role: 'reader'}, tokens.owner);
  await api('/api/v1/admin/tags', {action: 'grant', tenant_id: tenant.id, tag_id: 'finance', user_id: writerA.id, role: 'writer'}, tokens.owner);

  t.after(async () => {
    await server.stopKnowledgeWorkers?.();
    await new Promise(resolve => server.close(resolve));
    store.close();
    rmSync(dir, {recursive: true, force: true});
  });

  return {
    dir, dbFile, store, auth, server, baseUrl, tenant,
    users: {admin, owner, writerA, writerB, reader},
    scopes: {scopeA, scopeB, sopScope},
    tokens, api, mcp,
  };
}

test('splitDocumentChunks 生成确定性 batchTag，内容指纹规范化剥离随机批次头与空白差异', () => {
  const longText = Array.from({length: 50}, (_, i) => `## 章节 ${i + 1}\n${'详细规章内容用于验证分段哈希稳定性。'.repeat(55)}`).join('\n\n');
  const first = splitDocumentChunks(longText, {title: '运营手册', filename: 'ops.md'});
  const second = splitDocumentChunks(longText, {title: '运营手册', filename: 'ops.md'});
  assert.ok(first.length >= 2);
  assert.deepEqual(first, second);
  assert.match(first[0].text, /导入批次：[0-9a-f]{8}/);

  const legacyA = '# 运营手册（第 1/2 节）\n\n> 来源文件：ops.md ｜ 导入批次：11aa22bb ｜ 第 1/2 节\n\n正文内容\r\n';
  const legacyB = '\uFEFF  # 运营手册（第 1/2 节）\n\n> 来源文件：ops.md ｜ 导入批次：cc33dd44 ｜ 第 1/2 节\n\n正文内容  \n\n\n';
  assert.equal(normalizeContentForHash(legacyA), normalizeContentForHash(legacyB));
  assert.equal(contentFingerprint(legacyA), contentFingerprint(legacyB));

  const noFileA = '# 手册（第 1/2 节）\n\n> 导入批次：aaaa1111 ｜ 第 1/2 节\n\n正文';
  const noFileB = '# 手册（第 1/2 节）\n\n> 导入批次：bbbb2222 ｜ 第 1/2 节\n\n正文';
  assert.equal(contentFingerprint(noFileA), contentFingerprint(noFileB));
});

test('同人重传、跨人重传、换 draftKey 重传与大文件分段重传均静默去重返回原记录', async t => {
  const f = await setupDedupEnv(t);
  const countRecords = () => f.store.db.prepare('SELECT COUNT(*) AS n FROM records').get().n;

  // 1) 同人换 draftKey 重传（documents/import 与 records 双入口）
  const first = await f.api('/api/v1/documents/import', {
    scope_id: f.scopes.sopScope.id,
    text: '每日 08:30 开灯检查冷藏柜温度保持 0-4℃。',
    idempotency_key: 'draft-key-001',
  }, f.tokens.writerA);
  assert.equal(first.status, 200);
  assert.equal(first.data.created_count, 1);
  assert.equal(first.data.deduplicated_count, 0);
  assert.equal(first.data.deduplicated, false);
  const orig = first.data.records[0];
  assert.equal(orig.author_id, f.users.writerA.id);
  const countAfterFirst = countRecords();

  // 前端换新 draftKey + CRLF/首尾空白差异重传
  const sameUserNewKey = await f.api('/api/v1/documents/import', {
    scope_id: f.scopes.sopScope.id,
    chunks: ['  \r\n每日 08:30 开灯检查冷藏柜温度保持 0-4℃。\r\n  '],
    idempotency_key: 'draft-key-002-new-random',
  }, f.tokens.writerA);
  assert.equal(sameUserNewKey.status, 200);
  assert.equal(sameUserNewKey.data.created_count, 0);
  assert.equal(sameUserNewKey.data.deduplicated_count, 1);
  assert.equal(sameUserNewKey.data.deduplicated, true);
  assert.equal(sameUserNewKey.data.records[0].id, orig.id);
  assert.equal(sameUserNewKey.data.records[0].recorded_at, orig.recorded_at);
  assert.equal(sameUserNewKey.data.records[0].author_id, f.users.writerA.id);
  assert.equal(sameUserNewKey.data.records[0].version, orig.version);
  assert.equal(sameUserNewKey.data.records[0].deduplicated, true);
  assert.equal(countRecords(), countAfterFirst);

  // 2) 跨人重传（writerB 通过 /api/v1/records、/api/v1/documents/import、MCP 重复写入同一内容）
  const crossUserRec = await f.api('/api/v1/records', {
    scope_id: f.scopes.sopScope.id,
    text: '每日 08:30 开灯检查冷藏柜温度保持 0-4℃。',
    idempotency_key: 'writerb-rec-1',
  }, f.tokens.writerB);
  assert.equal(crossUserRec.status, 200);
  assert.equal(crossUserRec.data.deduplicated, true);
  assert.equal(crossUserRec.data.id, orig.id);
  assert.equal(crossUserRec.data.recorded_at, orig.recorded_at);
  assert.equal(crossUserRec.data.author_id, f.users.writerA.id);
  assert.equal(crossUserRec.data.version, orig.version);
  assert.equal(countRecords(), countAfterFirst);

  const mcpTokenB = issueMcpToken(f.auth, {email: 'writerb@example.test', label: 'b-mcp'}).token;
  const crossUserMcp = await f.mcp(mcpTokenB, 'knowledge_save', {
    scope_id: f.scopes.sopScope.id,
    text: '每日 08:30 开灯检查冷藏柜温度保持 0-4℃。',
    idempotency_key: 'writerb-mcp-1',
  });
  assert.equal(crossUserMcp.isError, false);
  assert.equal(crossUserMcp.payload.deduplicated, true);
  assert.equal(crossUserMcp.payload.record.id, orig.id);
  assert.equal(crossUserMcp.payload.record.author_id, f.users.writerA.id);
  assert.equal(crossUserMcp.payload.record.author, '店长甲');
  assert.equal(countRecords(), countAfterFirst);

  // 3) 大文件分段重传（包含同一文件二次 parse + 换 draftKey + 模拟旧随机导入批次头）
  const longDoc = Array.from({length: 50}, (_, i) => `## 分段 ${i + 1}\n${'大文件标准操作规范条款正文。'.repeat(55)}`).join('\n\n');
  const parsed1 = await parseUploadedDocument({
    filename: 'big-sop.md',
    content_base64: Buffer.from(longDoc, 'utf8').toString('base64'),
  });
  assert.ok(parsed1.chunks.length >= 2);
  const longImport1 = await f.api('/api/v1/documents/import', {
    scope_id: f.scopes.scopeA.id,
    filename: parsed1.filename,
    title: parsed1.title,
    chunks: parsed1.chunks.map(c => c.text),
    idempotency_key: 'big-draft-1',
  }, f.tokens.writerA);
  assert.equal(longImport1.status, 200);
  assert.equal(longImport1.data.created_count, parsed1.chunks.length);
  const countAfterBig = countRecords();

  const parsed2 = await parseUploadedDocument({
    filename: 'big-sop.md',
    content_base64: Buffer.from(longDoc, 'utf8').toString('base64'),
  });
  assert.deepEqual(parsed2.chunks, parsed1.chunks);

  // 模拟不同人 + 新 draftKey + 历史随机批次号差异
  const legacyBatchChunks = parsed2.chunks.map(c => c.text.replace(/导入批次：[0-9a-f]{8}/, '导入批次：deadbeef'));
  const longImport2 = await f.api('/api/v1/documents/import', {
    scope_id: f.scopes.scopeA.id,
    chunks: legacyBatchChunks,
    idempotency_key: 'big-draft-2-other-user',
  }, f.tokens.writerB);
  assert.equal(longImport2.status, 200);
  assert.equal(longImport2.data.created_count, 0);
  assert.equal(longImport2.data.deduplicated_count, parsed1.chunks.length);
  assert.equal(longImport2.data.deduplicated, true);
  assert.deepEqual(
    longImport2.data.records.map(r => r.id),
    longImport1.data.records.map(r => r.id),
  );
  assert.equal(countRecords(), countAfterBig);
});

test('documents/import 打通 access_tags/topic_tags、不同标签集隔离与批量导入部分重复', async t => {
  const f = await setupDedupEnv(t);
  const countRecords = () => f.store.db.prepare('SELECT COUNT(*) AS n FROM records').get().n;

  // 只读权限用户对自定义 access_tags 调用 parse / import 均被拒 403
  const roParse = await f.api('/api/v1/documents/parse', {
    access_tags: ['rd'],
    filename: 'ro.md',
    content_base64: Buffer.from('# 测试', 'utf8').toString('base64'),
  }, f.tokens.reader);
  assert.equal(roParse.status, 403);

  const roImport = await f.api('/api/v1/documents/import', {
    access_tags: ['rd'],
    text: '只读不能写入研发标签',
    idempotency_key: 'ro-rd-1',
  }, f.tokens.reader);
  assert.equal(roImport.status, 403);

  // 1) 通过 access_tags + topic_tags 导入（不传 scope_id）
  const sharedText = '统一发布规范：每次发版前需完成回滚预案核查。';
  const rdImport = await f.api('/api/v1/documents/import', {
    access_tags: ['rd'],
    topic_tags: ['发版规范', '研发流程'],
    text: sharedText,
    idempotency_key: 'tag-rd-1',
  }, f.tokens.writerA);
  assert.equal(rdImport.status, 200);
  assert.equal(rdImport.data.created_count, 1);
  assert.equal(rdImport.data.deduplicated_count, 0);
  assert.deepEqual(rdImport.data.access_tags.map(x => x.id), ['rd']);
  assert.deepEqual(rdImport.data.topic_tags, ['发版规范', '研发流程']);
  const rdId = rdImport.data.records[0].id;

  // 可通过统一检索 + topic_tags 命中，且无 rd 权限的 scope 不串号
  const rdSearch = await f.api('/api/v1/search', {
    query: '回滚预案',
    access_tags: ['rd'],
    topic_tags: ['发版规范'],
  }, f.tokens.reader);
  assert.equal(rdSearch.status, 200);
  assert.deepEqual(rdSearch.data.records.map(r => r.id), [rdId]);

  // 2) 用标签名称 "研发" 重传同一内容 -> 解析到相同 ['rd'] 命中去重
  const rdByName = await f.api('/api/v1/documents/import', {
    access_tags: ['研发'],
    text: sharedText,
    idempotency_key: 'tag-rd-name-2',
  }, f.tokens.writerB);
  assert.equal(rdByName.status, 200);
  assert.equal(rdByName.data.created_count, 0);
  assert.equal(rdByName.data.deduplicated_count, 1);
  assert.equal(rdByName.data.records[0].id, rdId);

  // 3) 不同 access_tags 隔离：写入 ['finance'] 和 ['rd', 'finance'] 必须允许且各自独立
  const finImport = await f.api('/api/v1/documents/import', {
    access_tags: ['finance'],
    text: sharedText,
    idempotency_key: 'tag-fin-1',
  }, f.tokens.writerA);
  assert.equal(finImport.status, 200);
  assert.equal(finImport.data.created_count, 1);
  assert.notEqual(finImport.data.records[0].id, rdId);

  const bothImport = await f.api('/api/v1/documents/import', {
    access_tags: ['rd', 'finance'],
    text: sharedText,
    idempotency_key: 'tag-both-1',
  }, f.tokens.writerA);
  assert.equal(bothImport.status, 200);
  assert.equal(bothImport.data.created_count, 1);
  const bothId = bothImport.data.records[0].id;
  assert.notEqual(bothId, rdId);
  assert.notEqual(bothId, finImport.data.records[0].id);

  // 4) 相同 access_tags 集合但传入顺序不同 ['finance', 'rd'] -> 命中同一集合去重
  const bothReordered = await f.api('/api/v1/documents/import', {
    access_tags: ['finance', 'rd'],
    text: sharedText,
    idempotency_key: 'tag-both-reordered',
  }, f.tokens.writerA);
  assert.equal(bothReordered.status, 200);
  assert.equal(bothReordered.data.created_count, 0);
  assert.equal(bothReordered.data.deduplicated, true);
  assert.equal(bothReordered.data.records[0].id, bothId);

  // 5) scope_id 兼容入口与 access_tags: ['scope:<id>'] 互通去重，且不同 scope_id 隔离
  const scopeAImport = await f.api('/api/v1/documents/import', {
    scope_id: f.scopes.scopeA.id,
    text: sharedText,
    idempotency_key: 'scope-a-1',
  }, f.tokens.writerA);
  assert.equal(scopeAImport.status, 200);
  assert.equal(scopeAImport.data.created_count, 1);
  const scopeARecId = scopeAImport.data.records[0].id;

  const scopeAViaTag = await f.api('/api/v1/documents/import', {
    access_tags: [`scope:${f.scopes.scopeA.id}`],
    text: sharedText,
    idempotency_key: 'scope-a-via-tag',
  }, f.tokens.writerB);
  assert.equal(scopeAViaTag.status, 200);
  assert.equal(scopeAViaTag.data.created_count, 0);
  assert.equal(scopeAViaTag.data.records[0].id, scopeARecId);

  const scopeBImport = await f.api('/api/v1/documents/import', {
    scope_id: f.scopes.scopeB.id,
    text: sharedText,
    idempotency_key: 'scope-b-1',
  }, f.tokens.writerA);
  assert.equal(scopeBImport.status, 200);
  assert.equal(scopeBImport.data.created_count, 1);
  assert.notEqual(scopeBImport.data.records[0].id, scopeARecId);

  // 6) 批量导入部分重复场景（chunk1 重复，chunk2、chunk3 为新内容）
  const c1 = '批量导入章节一：既有规范文本。';
  const c2 = '批量导入章节二：新增验收标准。';
  const c3 = '批量导入章节三：新增应急预案。';
  const seedC1 = await f.api('/api/v1/documents/import', {
    access_tags: ['rd'],
    chunks: [c1],
    idempotency_key: 'seed-c1',
  }, f.tokens.writerA);
  assert.equal(seedC1.data.created_count, 1);
  const countBeforePartial = countRecords();

  const partial = await f.api('/api/v1/documents/import', {
    access_tags: ['rd'],
    chunks: [c1, c2, c3],
    idempotency_key: 'partial-batch-1',
  }, f.tokens.writerB);
  assert.equal(partial.status, 200);
  assert.equal(partial.data.created_count, 2);
  assert.equal(partial.data.deduplicated_count, 1);
  assert.equal(partial.data.deduplicated, false);
  assert.equal(partial.data.records.length, 3);
  assert.equal(partial.data.records[0].deduplicated, true);
  assert.equal(partial.data.records[0].id, seedC1.data.records[0].id);
  assert.equal(partial.data.records[0].author_id, f.users.writerA.id);
  assert.equal(partial.data.records[1].deduplicated, false);
  assert.equal(partial.data.records[2].deduplicated, false);
  assert.equal(countRecords(), countBeforePartial + 2);
});

test('撤回后允许重传、更正与改标签后指纹同步更新', async t => {
  const f = await setupDedupEnv(t);

  const created = await f.api('/api/v1/records', {
    access_tags: ['rd'],
    text: '生命周期测试：初始版本内容',
    idempotency_key: 'lc-1',
  }, f.tokens.writerA);
  assert.equal(created.status, 200);
  const origId = created.data.id;

  // 撤回后（deleted=1），同一范围可再次导入同内容并生成新记录
  const withdrawn = await f.api('/api/v1/withdraw', {id: origId, version: 1}, f.tokens.writerA);
  assert.equal(withdrawn.status, 200);

  const afterWithdraw = await f.api('/api/v1/records', {
    access_tags: ['rd'],
    text: '生命周期测试：初始版本内容',
    idempotency_key: 'lc-2',
  }, f.tokens.writerB);
  assert.equal(afterWithdraw.status, 200);
  assert.equal(Boolean(afterWithdraw.data.deduplicated), false);
  assert.notEqual(afterWithdraw.data.id, origId);

  // 更正（correct）后，新内容命中去重且返回最新 version，旧内容不再阻塞
  const corrected = await f.api('/api/v1/correct', {
    id: afterWithdraw.data.id,
    version: 1,
    text: '生命周期测试：已更正版本内容',
    changes: [],
  }, f.tokens.writerB);
  assert.equal(corrected.status, 200);
  assert.equal(corrected.data.version, 2);

  const dupCorrected = await f.api('/api/v1/records', {
    access_tags: ['rd'],
    text: '生命周期测试：已更正版本内容',
    idempotency_key: 'lc-3',
  }, f.tokens.writerA);
  assert.equal(dupCorrected.status, 200);
  assert.equal(dupCorrected.data.deduplicated, true);
  assert.equal(dupCorrected.data.id, afterWithdraw.data.id);
  assert.equal(dupCorrected.data.version, 2);

  // 通过 records/tags 改标签到 ['finance'] 后，原 ['rd'] 可重新写入，而 ['finance'] 命中去重
  const retagged = await f.api('/api/v1/records/tags', {
    id: afterWithdraw.data.id,
    access_tags: ['finance'],
  }, f.tokens.owner);
  assert.equal(retagged.status, 200);

  const writeRdAgain = await f.api('/api/v1/records', {
    access_tags: ['rd'],
    text: '生命周期测试：已更正版本内容',
    idempotency_key: 'lc-4',
  }, f.tokens.writerA);
  assert.equal(writeRdAgain.status, 200);
  assert.equal(Boolean(writeRdAgain.data.deduplicated), false);
  assert.notEqual(writeRdAgain.data.id, afterWithdraw.data.id);

  const dupFinance = await f.api('/api/v1/records', {
    access_tags: ['finance'],
    text: '生命周期测试：已更正版本内容',
    idempotency_key: 'lc-5',
  }, f.tokens.writerA);
  assert.equal(dupFinance.status, 200);
  assert.equal(dupFinance.data.deduplicated, true);
  assert.equal(dupFinance.data.id, afterWithdraw.data.id);
});

test('存量历史记录幂等回填逻辑与 backfill-content-hashes.mjs 脚本', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-dedup-backfill-'));
  const dbFile = join(dir, 'legacy.sqlite');
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  // 1) 初始化旧库并模拟删空 record_content_hashes（模拟升级前存量数据）
  let store = new Store(dbFile);
  const project = store.defaultProject();
  const u1 = store.user('旧作者', 'legacy-u1');
  const u2 = store.user('新作者', 'legacy-u2');
  store.grant(project.id, u1.id);
  store.grant(project.id, u2.id);

  const r1 = store.add(u1, project.id, {
    text: '# 旧手册（第 1/2 节）\n\n> 来源文件：old.md ｜ 导入批次：a1b2c3d4 ｜ 第 1/2 节\n\n存量规范内容',
    idempotency: 'old-1',
  });
  store.close();

  const rawDb = new DatabaseSync(dbFile);
  rawDb.exec('DROP TABLE record_content_hashes');
  rawDb.close();

  // 2) CLI 脚本 --dry-run 与正式执行（两次执行验证幂等性）
  const scriptPath = fileURLToPath(new URL('../scripts/backfill-content-hashes.mjs', import.meta.url));
  const dryRun = spawnSync(process.execPath, [scriptPath, '--db', dbFile, '--dry-run'], {encoding: 'utf8'});
  assert.equal(dryRun.status, 0, dryRun.stderr);
  const dryJson = JSON.parse(dryRun.stdout);
  assert.equal(dryJson.ok, true);
  assert.equal(dryJson.dry_run, true);
  assert.equal(dryJson.missing_hashes, 1);

  const run1 = spawnSync(process.execPath, [scriptPath, '--db', dbFile], {encoding: 'utf8'});
  assert.equal(run1.status, 0, run1.stderr);
  const json1 = JSON.parse(run1.stdout);
  assert.equal(json1.ok, true);
  assert.equal(json1.backfilled, 1);
  assert.equal(json1.total_hashes, 1);

  const run2 = spawnSync(process.execPath, [scriptPath, '--db', dbFile], {encoding: 'utf8'});
  assert.equal(run2.status, 0, run2.stderr);
  const json2 = JSON.parse(run2.stdout);
  assert.equal(json2.ok, true);
  assert.equal(json2.backfilled, 0);
  assert.equal(json2.total_hashes, 1);

  // 3) 重新打开 Store 后，再以不同批次号/不同作者写入同一存量内容应命中去重
  store = new Store(dbFile);
  try {
    const dup = store.add(u2, project.id, {
      text: '# 旧手册（第 1/2 节）\n\n> 来源文件：old.md ｜ 导入批次：99887766 ｜ 第 1/2 节\n\n存量规范内容\r\n',
      idempotency: 'new-2',
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.id, r1.id);
    assert.equal(dup.author_id, u1.id);
    assert.equal(store.records(u1, project.id).length, 1);
  } finally {
    store.close();
  }
});
